import * as THREE from 'three';

const CELL_SIZE = 64;
const MIN_INSTANCED_BATCH = 6;
const MIN_BATCHED_MESH = 6;
const MAX_BATCH_VERTICES = 65536;
const MAX_BATCH_INDICES = 196608;
const MAX_BATCH_INSTANCES = 512;
const MIN_GROUP_DESCENDANTS_FOR_CULL = 12;

// Pre-allocated scratch objects (zero per-frame GC pressure)
const _projScreenMatrix = new THREE.Matrix4();
const _frustum = new THREE.Frustum();
const _box3 = new THREE.Box3();
const _vec3 = new THREE.Vector3();

interface TrackedSourceMesh {
  mesh: THREE.Mesh;
  matrixSnapshot: Float32Array;
  expectedMaterial: THREE.Material;
  expectedGeometry: THREE.BufferGeometry;
}

interface ProxyBatch {
  kind: 'instanced' | 'batched';
  proxy: THREE.InstancedMesh | THREE.BatchedMesh;
  sources: TrackedSourceMesh[];
  invalidated: boolean;
}

interface CullableGroupEntry {
  group: THREE.Group;
  worldBox: THREE.Box3;
  matrixSnapshot: Float32Array;
  descendantCount: number;
}

export interface SpatialOptimizerStats {
  instancedProxies: number;
  batchedProxies: number;
  batchedSourceMeshes: number;
  culledGroups: number;
  cellCount: number;
}

function matricesEqual(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  for (let i = 0; i < 16; i++) {
    if (Math.abs(a[i] - b[i]) > 1e-6) return false;
  }
  return true;
}

function getGeometryAttributeSignature(geo: THREE.BufferGeometry): string | null {
  const pos = geo.attributes.position;
  if (!pos) return null;
  const attrs = Object.keys(geo.attributes).sort();
  // Ensure every attribute is a regular BufferAttribute (not InterleavedBufferAttribute)
  for (const name of attrs) {
    const attr = geo.attributes[name];
    if (!attr || ('isInterleavedBufferAttribute' in attr && attr.isInterleavedBufferAttribute)) {
      return null;
    }
  }
  const hasIndex = geo.index !== null ? 'idx' : 'nonidx';
  return `${hasIndex}:${attrs.join(',')}`;
}

function isMeshEligibleForStaticBatch(mesh: THREE.Mesh): boolean {
  if (!mesh.isMesh) return false;
  if ((mesh as THREE.Mesh & { isInstancedMesh?: boolean }).isInstancedMesh) return false;
  if ((mesh as THREE.Mesh & { isSkinnedMesh?: boolean }).isSkinnedMesh) return false;
  if ((mesh as THREE.Mesh & { isBatchedMesh?: boolean }).isBatchedMesh) return false;
  if (mesh.userData?.__noveraCoreHelper) return false;
  if (!mesh.visible) return false;

  const mat = mesh.material;
  if (!mat || Array.isArray(mat)) return false;
  if (mat.transparent || mat.opacity < 1 || mat.alphaTest > 0) return false;
  if ('wireframe' in mat && (mat as THREE.MeshStandardMaterial).wireframe) return false;
  if (mesh.morphTargetInfluences && mesh.morphTargetInfluences.length > 0) return false;
  if (mesh.customDepthMaterial || mesh.customDistanceMaterial) return false;
  if (mesh.onBeforeRender !== THREE.Mesh.prototype.onBeforeRender) return false;

  const geo = mesh.geometry;
  if (!geo || !geo.isBufferGeometry || !geo.attributes.position) return false;

  return true;
}

function hasVisibleAncestorChain(obj: THREE.Object3D): boolean {
  let curr: THREE.Object3D | null = obj;
  while (curr) {
    if (!curr.visible) return false;
    curr = curr.parent;
  }
  return true;
}

function getCellKey(x: number, y: number, z: number): string {
  const cx = Math.floor(x / CELL_SIZE);
  const cy = Math.floor(y / CELL_SIZE);
  const cz = Math.floor(z / CELL_SIZE);
  return `${cx},${cy},${cz}`;
}

/**
 * Core-owned spatial partitioning, hierarchical group frustum culling,
 * and non-destructive static InstancedMesh / BatchedMesh proxy batching.
 *
 * Guarantees:
 * - Never modifies extension source code, geometries, materials, or lights.
 * - Keeps original meshes intact in `scene`; proxy meshes are attached only
 *   during `renderer.render()` and tagged `__noveraCoreHelper = true`.
 * - Automatically detects any transform/material/visibility mutation and
 *   excludes dynamic objects from static batching.
 */
export class SpatialOptimizer {
  private scene: THREE.Scene;
  private proxyGroup: THREE.Group;
  private batches: ProxyBatch[] = [];
  private cullableGroups: CullableGroupEntry[] = [];
  private spatialCells = new Map<string, number>();
  private dynamicExcluded = new Set<string>();

  private dirty = false;
  private rebuildTimerId: ReturnType<typeof setTimeout> | null = null;

  // Per-frame temporary visibility overrides restored immediately in postRender()
  private temporarilyHidden: THREE.Object3D[] = [];
  private lastCulledGroups = 0;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.proxyGroup = new THREE.Group();
    this.proxyGroup.name = '__NoveraSpatialProxyGroup';
    this.proxyGroup.userData.__noveraCoreHelper = true;
    this.proxyGroup.visible = false;
    this.scene.add(this.proxyGroup);
  }

  markDirty(): void {
    this.dirty = true;
  }

  scheduleRebuild(delayMs = 80): void {
    this.dirty = true;
    if (this.rebuildTimerId !== null) return;
    this.rebuildTimerId = globalThis.setTimeout(() => {
      this.rebuildTimerId = null;
      if (this.dirty) {
        this.rebuild();
      }
    }, delayMs);
  }

  clearDynamicExclusions(): void {
    this.dynamicExcluded.clear();
  }

  rebuild(): void {
    this.dirty = false;
    this.disposeBatches();
    this.cullableGroups = [];
    this.spatialCells.clear();

    // Update world matrices once for clean bounds & cell assignment
    this.scene.updateMatrixWorld(true);

    const eligibleByCellAndGeo = new Map<string, THREE.Mesh[]>();

    // Collect cullable groups and static batch candidates
    for (const rootChild of this.scene.children) {
      if (rootChild.userData?.__noveraCoreHelper) continue;
      this.scanSubtree(rootChild, eligibleByCellAndGeo);
    }

    const leftoversByCellAndMat = new Map<string, THREE.Mesh[]>();

    for (const [geoKey, meshes] of eligibleByCellAndGeo.entries()) {
      if (meshes.length >= MIN_INSTANCED_BATCH) {
        const first = meshes[0];
        const instMesh = new THREE.InstancedMesh(first.geometry, first.material, meshes.length);
        instMesh.userData.__noveraCoreHelper = true;
        instMesh.castShadow = first.castShadow;
        instMesh.receiveShadow = first.receiveShadow;
        instMesh.renderOrder = first.renderOrder;
        instMesh.frustumCulled = true;

        const sources: TrackedSourceMesh[] = new Array(meshes.length);
        for (let i = 0; i < meshes.length; i++) {
          const m = meshes[i];
          instMesh.setMatrixAt(i, m.matrixWorld);
          sources[i] = {
            mesh: m,
            matrixSnapshot: new Float32Array(m.matrixWorld.elements),
            expectedMaterial: first.material as THREE.Material,
            expectedGeometry: first.geometry,
          };
        }
        instMesh.instanceMatrix.needsUpdate = true;
        instMesh.computeBoundingBox();
        instMesh.computeBoundingSphere();

        this.proxyGroup.add(instMesh);
        this.batches.push({
          kind: 'instanced',
          proxy: instMesh,
          sources,
          invalidated: false,
        });
      } else {
        // Group leftovers by spatial cell + material + shadow/render state for BatchedMesh
        const pipeIdx = geoKey.indexOf('|');
        const cellKey = geoKey.slice(0, pipeIdx);
        for (const m of meshes) {
          const sig = getGeometryAttributeSignature(m.geometry);
          if (!sig) continue;
          const mat = m.material as THREE.Material;
          const matKey = `${cellKey}|${mat.uuid}|${m.castShadow ? 1 : 0}|${m.receiveShadow ? 1 : 0}|${m.renderOrder}|${sig}`;
          let arr = leftoversByCellAndMat.get(matKey);
          if (!arr) {
            arr = [];
            leftoversByCellAndMat.set(matKey, arr);
          }
          arr.push(m);
        }
      }
    }

    for (const meshes of leftoversByCellAndMat.values()) {
      if (meshes.length < MIN_BATCHED_MESH) continue;
      this.createBatchedMeshChunks(meshes);
    }
  }

  private scanSubtree(
    node: THREE.Object3D,
    eligibleByCellAndGeo: Map<string, THREE.Mesh[]>,
  ): { meshCount: number; hasDynamicOrLight: boolean } {
    if (node.userData?.__noveraCoreHelper) {
      return { meshCount: 0, hasDynamicOrLight: true };
    }

    const anyNode = node as THREE.Object3D & {
      isLight?: boolean;
      isCamera?: boolean;
      isSkinnedMesh?: boolean;
      isMesh?: boolean;
      isInstancedMesh?: boolean;
    };

    if (anyNode.isLight || anyNode.isCamera || anyNode.isSkinnedMesh) {
      return { meshCount: 0, hasDynamicOrLight: true };
    }

    let meshCount = 0;
    let hasDynamicOrLight = false;

    if (anyNode.isMesh) {
      const mesh = node as THREE.Mesh;
      meshCount = 1;

      if (mesh.geometry) {
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
      }

      if (
        !this.dynamicExcluded.has(mesh.uuid) &&
        hasVisibleAncestorChain(mesh) &&
        isMeshEligibleForStaticBatch(mesh)
      ) {
        _vec3.setFromMatrixPosition(mesh.matrixWorld);
        const cellKey = getCellKey(_vec3.x, _vec3.y, _vec3.z);
        this.spatialCells.set(cellKey, (this.spatialCells.get(cellKey) ?? 0) + 1);

        const mat = mesh.material as THREE.Material;
        const geoKey = `${cellKey}|${mesh.geometry.uuid}|${mat.uuid}|${mesh.castShadow ? 1 : 0}|${mesh.receiveShadow ? 1 : 0}|${mesh.renderOrder}`;
        let list = eligibleByCellAndGeo.get(geoKey);
        if (!list) {
          list = [];
          eligibleByCellAndGeo.set(geoKey, list);
        }
        list.push(mesh);
      }
    }

    for (const child of node.children) {
      const res = this.scanSubtree(child, eligibleByCellAndGeo);
      meshCount += res.meshCount;
      if (res.hasDynamicOrLight) hasDynamicOrLight = true;
    }

    if (
      (node as THREE.Group).isGroup &&
      node.visible &&
      !hasDynamicOrLight &&
      meshCount >= MIN_GROUP_DESCENDANTS_FOR_CULL
    ) {
      _box3.setFromObject(node);
      if (!_box3.isEmpty()) {
        this.cullableGroups.push({
          group: node as THREE.Group,
          worldBox: _box3.clone(),
          matrixSnapshot: new Float32Array(node.matrixWorld.elements),
          descendantCount: meshCount,
        });
      }
    }

    return { meshCount, hasDynamicOrLight };
  }

  private createBatchedMeshChunks(meshes: THREE.Mesh[]): void {
    let idx = 0;
    while (idx < meshes.length) {
      const chunk: THREE.Mesh[] = [];
      const uniqueGeos = new Map<string, number>();
      let vertexCount = 0;
      let indexCount = 0;

      while (idx < meshes.length && chunk.length < MAX_BATCH_INSTANCES) {
        const m = meshes[idx];
        const geo = m.geometry;
        const vCount = geo.attributes.position.count;
        const iCount = geo.index ? geo.index.count : vCount;

        if (!uniqueGeos.has(geo.uuid)) {
          if (
            chunk.length > 0 &&
            (vertexCount + vCount > MAX_BATCH_VERTICES || indexCount + iCount > MAX_BATCH_INDICES)
          ) {
            break;
          }
          uniqueGeos.set(geo.uuid, 1);
          vertexCount += vCount;
          indexCount += iCount;
        }
        chunk.push(m);
        idx++;
      }

      if (chunk.length < MIN_BATCHED_MESH || vertexCount === 0) {
        continue;
      }

      try {
        const first = chunk[0];
        const batched = new THREE.BatchedMesh(
          chunk.length,
          vertexCount,
          Math.max(indexCount, vertexCount),
          first.material as THREE.Material,
        );
        batched.userData.__noveraCoreHelper = true;
        batched.castShadow = first.castShadow;
        batched.receiveShadow = first.receiveShadow;
        batched.renderOrder = first.renderOrder;
        batched.frustumCulled = true;

        const geoIdMap = new Map<string, number>();
        const sources: TrackedSourceMesh[] = new Array(chunk.length);

        for (let i = 0; i < chunk.length; i++) {
          const m = chunk[i];
          let geoId = geoIdMap.get(m.geometry.uuid);
          if (geoId === undefined) {
            geoId = batched.addGeometry(m.geometry);
            geoIdMap.set(m.geometry.uuid, geoId);
          }
          const instId = batched.addInstance(geoId);
          batched.setMatrixAt(instId, m.matrixWorld);
          sources[i] = {
            mesh: m,
            matrixSnapshot: new Float32Array(m.matrixWorld.elements),
            expectedMaterial: first.material as THREE.Material,
            expectedGeometry: m.geometry,
          };
        }

        batched.computeBoundingBox();
        batched.computeBoundingSphere();
        this.proxyGroup.add(batched);
        this.batches.push({
          kind: 'batched',
          proxy: batched,
          sources,
          invalidated: false,
        });
      } catch {
        // Incompatible custom BufferGeometry layout; gracefully skip batching for this chunk
      }
    }
  }

  /**
   * Prepare hierarchical group frustum culling and proxy batches for `renderer.render()`.
   * Always pair with `postRender()` in a `try { ... } finally { ... }` block.
   */
  preRender(camera: THREE.Camera, allowBatching = true, allowGroupFrustumCull = true): void {
    this.temporarilyHidden.length = 0;
    this.lastCulledGroups = 0;

    if (this.dirty && this.rebuildTimerId === null) {
      this.scheduleRebuild(50);
    }

    // 1. Hierarchical group frustum culling (reduces Three.js scene traversal on large worlds)
    if (allowGroupFrustumCull && this.cullableGroups.length > 0) {
      camera.updateMatrixWorld();
      _projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      _frustum.setFromProjectionMatrix(_projScreenMatrix);

      for (let i = 0; i < this.cullableGroups.length; i++) {
        const entry = this.cullableGroups[i];
        if (!entry.group.visible || !entry.group.parent) continue;
        // Skip culling if group moved since bounds were computed
        if (!matricesEqual(entry.group.matrixWorld.elements, entry.matrixSnapshot)) continue;
        if (!_frustum.intersectsBox(entry.worldBox)) {
          entry.group.visible = false;
          this.temporarilyHidden.push(entry.group);
          this.lastCulledGroups++;
        }
      }
    }

    // 2. Activate static InstancedMesh / BatchedMesh proxies when verified unchanged
    if (!allowBatching || this.batches.length === 0) {
      this.proxyGroup.visible = false;
      return;
    }

    let activeBatchCount = 0;
    for (let b = 0; b < this.batches.length; b++) {
      const batch = this.batches[b];
      if (batch.invalidated) {
        batch.proxy.visible = false;
        continue;
      }

      let valid = true;
      for (let s = 0; s < batch.sources.length; s++) {
        const src = batch.sources[s];
        const m = src.mesh;
        if (
          !m.parent ||
          !m.visible ||
          m.material !== src.expectedMaterial ||
          m.geometry !== src.expectedGeometry ||
          !matricesEqual(m.matrixWorld.elements, src.matrixSnapshot)
        ) {
          this.dynamicExcluded.add(m.uuid);
          valid = false;
          break;
        }
      }

      if (!valid) {
        batch.invalidated = true;
        batch.proxy.visible = false;
        this.scheduleRebuild(120);
        continue;
      }

      batch.proxy.visible = true;
      activeBatchCount++;
      for (let s = 0; s < batch.sources.length; s++) {
        const m = batch.sources[s].mesh;
        m.visible = false;
        this.temporarilyHidden.push(m);
      }
    }

    this.proxyGroup.visible = activeBatchCount > 0;
  }

  postRender(): void {
    this.proxyGroup.visible = false;
    for (let i = 0; i < this.temporarilyHidden.length; i++) {
      this.temporarilyHidden[i].visible = true;
    }
    this.temporarilyHidden.length = 0;
  }

  getStats(): SpatialOptimizerStats {
    let instancedProxies = 0;
    let batchedProxies = 0;
    let batchedSourceMeshes = 0;

    for (let i = 0; i < this.batches.length; i++) {
      const b = this.batches[i];
      if (b.invalidated) continue;
      if (b.kind === 'instanced') instancedProxies++;
      else batchedProxies++;
      batchedSourceMeshes += b.sources.length;
    }

    return {
      instancedProxies,
      batchedProxies,
      batchedSourceMeshes,
      culledGroups: this.lastCulledGroups,
      cellCount: this.spatialCells.size,
    };
  }

  private disposeBatches(): void {
    for (const batch of this.batches) {
      this.proxyGroup.remove(batch.proxy);
      batch.proxy.dispose();
    }
    this.batches = [];
  }

  dispose(): void {
    if (this.rebuildTimerId !== null) {
      globalThis.clearTimeout(this.rebuildTimerId);
      this.rebuildTimerId = null;
    }
    this.postRender();
    this.disposeBatches();
    this.cullableGroups = [];
    this.spatialCells.clear();
    this.dynamicExcluded.clear();
    this.scene.remove(this.proxyGroup);
  }
}
