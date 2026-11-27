import * as THREE from 'three';
import type { InitializationScheduler } from './InitializationScheduler';

const CELL_SIZE = 96;
const MIN_INSTANCED_BATCH = 4;
const INSTANCED_DIRECT_THRESHOLD = 16;
const MIN_BATCHED_MESH = 4;
const MAX_BATCH_VERTICES = 65536;
const MAX_BATCH_INDICES = 196608;
const MAX_BATCH_INSTANCES = 512;
const MIN_GROUP_DESCENDANTS_FOR_CULL = 4;
const INCREMENTAL_SCAN_THRESHOLD = 80;
const SUBPIXEL_CULL_RADIUS_PX = 0.45;

// Pre-allocated scratch objects (zero per-frame GC pressure)
const _projScreenMatrix = new THREE.Matrix4();
const _frustum = new THREE.Frustum();
const _box3 = new THREE.Box3();
const _vec3 = new THREE.Vector3();
const _sphere = new THREE.Sphere();

interface TrackedSourceMesh {
  mesh: THREE.Mesh;
  matrixSnapshot: Float32Array;
  expectedMaterial: THREE.Material;
  expectedGeometry: THREE.BufferGeometry;
}

interface ProxyBatch {
  kind: 'instanced' | 'batched';
  proxy: THREE.InstancedMesh | THREE.BatchedMesh;
  worldBox: THREE.Box3;
  boundingSphere: THREE.Sphere;
  sources: TrackedSourceMesh[];
  invalidated: boolean;
}

interface CullableGroupEntry {
  group: THREE.Group;
  worldBox: THREE.Box3;
  boundingSphere: THREE.Sphere;
  matrixSnapshot: Float32Array;
  descendantCount: number;
}

export interface SpatialOptimizerStats {
  instancedProxies: number;
  batchedProxies: number;
  batchedSourceMeshes: number;
  culledGroups: number;
  cellCount: number;
  lodCount: number;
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

function countSceneNodes(root: THREE.Scene, limit = 120): number {
  let count = 0;
  const stack: THREE.Object3D[] = [];
  for (let i = root.children.length - 1; i >= 0; i--) {
    const c = root.children[i];
    if (!c.userData?.__noveraCoreHelper) stack.push(c);
  }
  while (stack.length > 0) {
    const node = stack.pop()!;
    count++;
    if (count >= limit) return count;
    for (let i = node.children.length - 1; i >= 0; i--) {
      if (!node.children[i].userData?.__noveraCoreHelper) {
        stack.push(node.children[i]);
      }
    }
  }
  return count;
}

/**
 * Core-owned spatial partitioning, hierarchical & cell frustum culling,
 * LOD preservation, screen-space relevance culling, and non-destructive
 * static InstancedMesh / BatchedMesh proxy batching.
 *
 * Guarantees:
 * - Never modifies extension or world source code, geometries, materials, or lights.
 * - Never flattens or overrides `THREE.LOD` nodes or their detail children.
 * - Heavy scene rebuilds run incrementally via `InitializationScheduler` without freezing UI.
 */
export class SpatialOptimizer {
  private scene: THREE.Scene;
  private scheduler: InitializationScheduler | null;
  private proxyGroup: THREE.Group;
  private batches: ProxyBatch[] = [];
  private cullableGroups: CullableGroupEntry[] = [];
  private lodNodes: THREE.LOD[] = [];
  private spatialCells = new Map<string, number>();
  private dynamicExcluded = new Set<string>();

  private dirty = false;
  private rebuildTimerId: ReturnType<typeof setTimeout> | null = null;
  private rebuildSeq = 0;
  private disposed = false;

  // Per-frame temporary visibility overrides restored immediately in postRender()
  private temporarilyHidden: THREE.Object3D[] = [];
  private lastCulledGroups = 0;

  constructor(scene: THREE.Scene, scheduler: InitializationScheduler | null = null) {
    this.scene = scene;
    this.scheduler = scheduler;
    this.proxyGroup = new THREE.Group();
    this.proxyGroup.name = '__NoveraSpatialProxyGroup';
    this.proxyGroup.userData.__noveraCoreHelper = true;
    this.proxyGroup.visible = false;
    this.scene.add(this.proxyGroup);
  }

  markDirty(): void {
    this.dirty = true;
  }

  scheduleRebuild(delayMs = 45): void {
    if (this.disposed) return;
    this.dirty = true;
    if (delayMs <= 0) {
      if (this.rebuildTimerId !== null) {
        globalThis.clearTimeout(this.rebuildTimerId);
        this.rebuildTimerId = null;
      }
      queueMicrotask(() => {
        if (this.disposed || !this.dirty) return;
        const nodeCount = countSceneNodes(this.scene, INCREMENTAL_SCAN_THRESHOLD);
        if (this.scheduler && nodeCount >= INCREMENTAL_SCAN_THRESHOLD) {
          void this.rebuildIncremental();
        } else {
          this.rebuild();
        }
      });
      return;
    }
    if (this.rebuildTimerId !== null) return;
    this.rebuildTimerId = globalThis.setTimeout(() => {
      this.rebuildTimerId = null;
      if (this.disposed || !this.dirty) return;
      const nodeCount = countSceneNodes(this.scene, INCREMENTAL_SCAN_THRESHOLD);
      if (this.scheduler && nodeCount >= INCREMENTAL_SCAN_THRESHOLD) {
        void this.rebuildIncremental();
      } else {
        this.rebuild();
      }
    }, delayMs);
  }

  clearDynamicExclusions(): void {
    this.dynamicExcluded.clear();
  }

  rebuild(): void {
    if (this.disposed) return;
    this.rebuildSeq++;
    this.dirty = false;
    this.disposeBatches();
    this.cullableGroups = [];
    this.lodNodes = [];
    this.spatialCells.clear();

    this.scene.updateMatrixWorld(true);

    const eligibleByCellAndGeo = new Map<string, THREE.Mesh[]>();

    for (const rootChild of this.scene.children) {
      if (rootChild.userData?.__noveraCoreHelper) continue;
      this.scanSubtree(rootChild, eligibleByCellAndGeo);
    }

    const leftoversByCellAndMat = new Map<string, THREE.Mesh[]>();

    for (const [geoKey, meshes] of eligibleByCellAndGeo.entries()) {
      if (meshes.length >= INSTANCED_DIRECT_THRESHOLD) {
        this.buildInstancedProxy(meshes);
      } else {
        this.collectBatchedLeftovers(geoKey, meshes, leftoversByCellAndMat);
      }
    }

    for (const meshes of leftoversByCellAndMat.values()) {
      this.buildLeftoverGroup(meshes);
    }
  }

  /**
   * Time-sliced incremental rebuild for large scenes using `InitializationScheduler`.
   * Aborts gracefully if superseded by a newer rebuild or `dispose()`.
   */
  async rebuildIncremental(): Promise<void> {
    if (this.disposed) return;
    if (!this.scheduler) {
      this.rebuild();
      return;
    }

    const mySeq = ++this.rebuildSeq;
    const schedGen = this.scheduler.getGeneration();
    this.dirty = false;
    const stale = () =>
      this.disposed || mySeq !== this.rebuildSeq || schedGen !== this.scheduler?.getGeneration();

    this.scene.updateMatrixWorld(true);

    // Flatten non-helper nodes post-order so group subtree counts work iteratively
    const orderedNodes: THREE.Object3D[] = [];
    const stack: Array<{ node: THREE.Object3D; visited: boolean }> = [];
    for (let i = this.scene.children.length - 1; i >= 0; i--) {
      const child = this.scene.children[i];
      if (!child.userData?.__noveraCoreHelper) {
        stack.push({ node: child, visited: false });
      }
    }

    while (stack.length > 0) {
      const top = stack.pop()!;
      const anyNode = top.node as THREE.Object3D & {
        isLight?: boolean;
        isCamera?: boolean;
        isSkinnedMesh?: boolean;
        isLOD?: boolean;
      };
      if (top.node.userData?.__noveraCoreHelper) continue;
      if (anyNode.isLOD) {
        orderedNodes.push(top.node);
        continue;
      }
      if (anyNode.isLight || anyNode.isCamera || anyNode.isSkinnedMesh) {
        orderedNodes.push(top.node);
        continue;
      }
      if (top.visited || top.node.children.length === 0) {
        orderedNodes.push(top.node);
      } else {
        stack.push({ node: top.node, visited: true });
        for (let i = top.node.children.length - 1; i >= 0; i--) {
          const c = top.node.children[i];
          if (!c.userData?.__noveraCoreHelper) {
            stack.push({ node: c, visited: false });
          }
        }
      }
    }

    if (stale()) return;

    const nextBatches: ProxyBatch[] = [];
    const nextCullableGroups: CullableGroupEntry[] = [];
    const nextLodNodes: THREE.LOD[] = [];
    const nextSpatialCells = new Map<string, number>();
    const eligibleByCellAndGeo = new Map<string, THREE.Mesh[]>();
    const subtreeStats = new Map<THREE.Object3D, { meshCount: number; hasDynamicOrLight: boolean }>();

    const scanOk = await this.scheduler.processInBatches(
      orderedNodes,
      (node) => {
        const anyNode = node as THREE.Object3D & {
          isLight?: boolean;
          isCamera?: boolean;
          isSkinnedMesh?: boolean;
          isMesh?: boolean;
          isLOD?: boolean;
        };

        if (anyNode.isLOD) {
          nextLodNodes.push(node as THREE.LOD);
          subtreeStats.set(node, { meshCount: 0, hasDynamicOrLight: true });
          return;
        }
        if (anyNode.isLight || anyNode.isCamera || anyNode.isSkinnedMesh) {
          subtreeStats.set(node, { meshCount: 0, hasDynamicOrLight: true });
          return;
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
            nextSpatialCells.set(cellKey, (nextSpatialCells.get(cellKey) ?? 0) + 1);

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
          const st = subtreeStats.get(child);
          if (st) {
            meshCount += st.meshCount;
            if (st.hasDynamicOrLight) hasDynamicOrLight = true;
            subtreeStats.delete(child);
          }
        }

        if (
          (node as THREE.Group).isGroup &&
          node.visible &&
          !hasDynamicOrLight &&
          meshCount >= MIN_GROUP_DESCENDANTS_FOR_CULL
        ) {
          _box3.setFromObject(node);
          if (!_box3.isEmpty()) {
            const worldBox = _box3.clone();
            const boundingSphere = worldBox.getBoundingSphere(new THREE.Sphere());
            nextCullableGroups.push({
              group: node as THREE.Group,
              worldBox,
              boundingSphere,
              matrixSnapshot: new Float32Array(node.matrixWorld.elements),
              descendantCount: meshCount,
            });
          }
        }

        subtreeStats.set(node, { meshCount, hasDynamicOrLight });
      },
      {
        fastThreshold: INCREMENTAL_SCAN_THRESHOLD,
        minBatchSize: 64,
        priority: 'normal',
        label: 'spatial-scan',
        generation: schedGen,
      },
    );

    if (!scanOk || stale()) return;

    const leftoversByCellAndMat = new Map<string, THREE.Mesh[]>();
    const geoEntries = Array.from(eligibleByCellAndGeo.entries());

    const instOk = await this.scheduler.processInBatches(
      geoEntries,
      ([geoKey, meshes]) => {
        if (meshes.length >= INSTANCED_DIRECT_THRESHOLD) {
          const batch = this.createInstancedProxyEntry(meshes);
          if (batch) nextBatches.push(batch);
        } else {
          this.collectBatchedLeftovers(geoKey, meshes, leftoversByCellAndMat);
        }
      },
      {
        fastThreshold: 64,
        minBatchSize: 16,
        priority: 'normal',
        label: 'spatial-instancing',
        generation: schedGen,
      },
    );

    if (!instOk || stale()) {
      for (const b of nextBatches) b.proxy.dispose();
      return;
    }

    const leftoverGroups = Array.from(leftoversByCellAndMat.values()).filter(
      (m) => m.length >= MIN_BATCHED_MESH,
    );

    const batchOk = await this.scheduler.processInBatches(
      leftoverGroups,
      (meshes) => {
        this.buildLeftoverGroup(meshes, nextBatches);
      },
      {
        fastThreshold: 16,
        minBatchSize: 4,
        priority: 'low',
        label: 'spatial-batching',
        generation: schedGen,
      },
    );

    if (!batchOk || stale()) {
      for (const b of nextBatches) b.proxy.dispose();
      return;
    }

    // Atomic commit of newly constructed proxies & spatial cells
    this.disposeBatches();
    this.cullableGroups = nextCullableGroups;
    this.lodNodes = nextLodNodes;
    this.spatialCells = nextSpatialCells;
    for (const b of nextBatches) {
      this.proxyGroup.add(b.proxy);
      this.batches.push(b);
    }
  }

  private collectBatchedLeftovers(
    geoKey: string,
    meshes: THREE.Mesh[],
    leftoversByCellAndMat: Map<string, THREE.Mesh[]>,
  ): void {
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

  private buildLeftoverGroup(meshes: THREE.Mesh[], targetList?: ProxyBatch[]): void {
    if (meshes.length < MIN_BATCHED_MESH) return;
    const firstGeo = meshes[0].geometry;
    let singleGeometry = true;
    for (let i = 1; i < meshes.length; i++) {
      if (meshes[i].geometry !== firstGeo) {
        singleGeometry = false;
        break;
      }
    }
    if (singleGeometry && meshes.length >= MIN_INSTANCED_BATCH) {
      const entry = this.createInstancedProxyEntry(meshes);
      if (!entry) return;
      if (targetList) {
        targetList.push(entry);
      } else {
        this.proxyGroup.add(entry.proxy);
        this.batches.push(entry);
      }
      return;
    }
    this.createBatchedMeshChunks(meshes, targetList);
  }

  private createInstancedProxyEntry(meshes: THREE.Mesh[]): ProxyBatch | null {
    if (meshes.length < MIN_INSTANCED_BATCH) return null;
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

    const worldBox = instMesh.boundingBox ? instMesh.boundingBox.clone() : new THREE.Box3();
    const boundingSphere = instMesh.boundingSphere
      ? instMesh.boundingSphere.clone()
      : worldBox.getBoundingSphere(new THREE.Sphere());

    return {
      kind: 'instanced',
      proxy: instMesh,
      worldBox,
      boundingSphere,
      sources,
      invalidated: false,
    };
  }

  private buildInstancedProxy(meshes: THREE.Mesh[]): void {
    const entry = this.createInstancedProxyEntry(meshes);
    if (!entry) return;
    this.proxyGroup.add(entry.proxy);
    this.batches.push(entry);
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
      isLOD?: boolean;
    };

    // Never merge or batch children inside a THREE.LOD node — preserve native LOD switching
    if (anyNode.isLOD) {
      this.lodNodes.push(node as THREE.LOD);
      return { meshCount: 0, hasDynamicOrLight: true };
    }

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
        const worldBox = _box3.clone();
        const boundingSphere = worldBox.getBoundingSphere(new THREE.Sphere());
        this.cullableGroups.push({
          group: node as THREE.Group,
          worldBox,
          boundingSphere,
          matrixSnapshot: new Float32Array(node.matrixWorld.elements),
          descendantCount: meshCount,
        });
      }
    }

    return { meshCount, hasDynamicOrLight };
  }

  private createBatchedMeshChunks(
    meshes: THREE.Mesh[],
    targetList?: ProxyBatch[],
  ): void {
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

        const worldBox = batched.boundingBox ? batched.boundingBox.clone() : new THREE.Box3();
        const boundingSphere = batched.boundingSphere
          ? batched.boundingSphere.clone()
          : worldBox.getBoundingSphere(new THREE.Sphere());

        const batchEntry: ProxyBatch = {
          kind: 'batched',
          proxy: batched,
          worldBox,
          boundingSphere,
          sources,
          invalidated: false,
        };

        if (targetList) {
          targetList.push(batchEntry);
        } else {
          this.proxyGroup.add(batched);
          this.batches.push(batchEntry);
        }
      } catch {
        // Incompatible custom BufferGeometry layout; gracefully skip batching for this chunk
      }
    }
  }

  /**
   * Prepare hierarchical group frustum culling, screen-space sub-pixel culling,
   * and proxy batches for `renderer.render()`.
   * Always pair with `postRender()` in a `try { ... } finally { ... }` block.
   */
  preRender(
    camera: THREE.Camera,
    allowBatching = true,
    allowGroupFrustumCull = true,
    viewportHeightPx = 720,
  ): void {
    this.temporarilyHidden.length = 0;
    this.lastCulledGroups = 0;

    if (this.dirty && this.rebuildTimerId === null) {
      this.scheduleRebuild(50);
    }

    const perspCam = (camera as THREE.PerspectiveCamera).isPerspectiveCamera
      ? (camera as THREE.PerspectiveCamera)
      : null;
    const tanHalfFov = perspCam ? Math.tan((perspCam.fov * Math.PI) / 360) : 0;

    if (allowGroupFrustumCull || this.batches.length > 0) {
      camera.updateMatrixWorld();
      _projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      _frustum.setFromProjectionMatrix(_projScreenMatrix);
    }

    // 1. Hierarchical group frustum & sub-pixel relevance culling
    if (allowGroupFrustumCull && this.cullableGroups.length > 0) {
      for (let i = 0; i < this.cullableGroups.length; i++) {
        const entry = this.cullableGroups[i];
        if (!entry.group.visible || !entry.group.parent) continue;
        if (!matricesEqual(entry.group.matrixWorld.elements, entry.matrixSnapshot)) continue;

        let culled = !_frustum.intersectsBox(entry.worldBox);
        if (!culled && perspCam && tanHalfFov > 0 && entry.boundingSphere.radius > 0) {
          const dist = camera.position.distanceTo(entry.boundingSphere.center);
          if (dist > entry.boundingSphere.radius * 4) {
            const screenRadiusPx =
              (entry.boundingSphere.radius / (dist * tanHalfFov)) * (viewportHeightPx * 0.5);
            if (screenRadiusPx < SUBPIXEL_CULL_RADIUS_PX) {
              culled = true;
            }
          }
        }

        if (culled) {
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

      // Skip proxy draw altogether if entire batch cell is outside frustum or sub-pixel
      let proxyVisible = true;
      if (allowGroupFrustumCull && !batch.worldBox.isEmpty()) {
        if (!_frustum.intersectsBox(batch.worldBox)) {
          proxyVisible = false;
        } else if (perspCam && tanHalfFov > 0 && batch.boundingSphere.radius > 0) {
          _sphere.copy(batch.boundingSphere);
          const dist = camera.position.distanceTo(_sphere.center);
          if (dist > _sphere.radius * 4) {
            const screenRadiusPx =
              (_sphere.radius / (dist * tanHalfFov)) * (viewportHeightPx * 0.5);
            if (screenRadiusPx < SUBPIXEL_CULL_RADIUS_PX) {
              proxyVisible = false;
            }
          }
        }
      }

      batch.proxy.visible = proxyVisible;
      if (proxyVisible) {
        activeBatchCount++;
      }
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
      lodCount: this.lodNodes.length,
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
    this.disposed = true;
    this.rebuildSeq++;
    if (this.rebuildTimerId !== null) {
      globalThis.clearTimeout(this.rebuildTimerId);
      this.rebuildTimerId = null;
    }
    this.postRender();
    this.disposeBatches();
    this.cullableGroups = [];
    this.lodNodes = [];
    this.spatialCells.clear();
    this.dynamicExcluded.clear();
    this.scene.remove(this.proxyGroup);
  }
}
