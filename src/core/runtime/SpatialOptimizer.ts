import * as THREE from 'three';
import type { InitializationScheduler } from './InitializationScheduler';

const CELL_SIZE = 144;
const MIN_INSTANCED_BATCH = 6;
const INSTANCED_DIRECT_THRESHOLD = 12;
const MIN_BATCHED_MESH = 6;
const MAX_BATCH_VERTICES = 65535;
const MAX_BATCH_INDICES = 196608;
const MAX_BATCH_INSTANCES = 512;
const MIN_GROUP_DESCENDANTS_FOR_CULL = 4;
const MAX_UNBATCHED_GROUP_SNAPSHOTS = 64;
const INCREMENTAL_SCAN_THRESHOLD = 2500;
const SUBPIXEL_CULL_RADIUS_PX = 0.45;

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
  worldBox: THREE.Box3;
  boundingSphere: THREE.Sphere;
  sources: TrackedSourceMesh[];
  invalidated: boolean;
}

interface UnbatchedDescendantSnapshot {
  obj: THREE.Object3D;
  matrixSnapshot: Float32Array;
  childCount: number;
}

interface CullableGroupEntry {
  group: THREE.Group;
  worldBox: THREE.Box3;
  boundingSphere: THREE.Sphere;
  matrixSnapshot: Float32Array;
  directChildCount: number;
  descendantCount: number;
  unbatchedDescendants: UnbatchedDescendantSnapshot[];
}

interface ShadowWatcherEntry {
  obj: THREE.Object3D;
  matrixSnapshot: Float32Array;
  visibleSnapshot: boolean;
}

export interface SpatialOptimizerStats {
  instancedProxies: number;
  batchedProxies: number;
  batchedSourceMeshes: number;
  culledGroups: number;
  cellCount: number;
  lodCount: number;
  activeObjects: number;
  gpuMemoryEstimateBytes: number;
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
  const parts: string[] = [];
  for (const name of attrs) {
    const attr = geo.attributes[name];
    if (!attr || ('isInterleavedBufferAttribute' in attr && attr.isInterleavedBufferAttribute)) {
      return null;
    }
    const bufAttr = attr as THREE.BufferAttribute;
    const arrayType = bufAttr.array?.constructor?.name ?? 'unknown';
    parts.push(`${name}:${bufAttr.itemSize}:${bufAttr.normalized ? 1 : 0}:${arrayType}`);
  }
  const hasIndex = geo.index !== null ? 'idx' : 'nonidx';
  return `${hasIndex}:${parts.join(',')}`;
}

function isBoxFinite(box: THREE.Box3 | null): boolean {
  if (!box || box.isEmpty()) return false;
  return (
    Number.isFinite(box.min.x) &&
    Number.isFinite(box.min.y) &&
    Number.isFinite(box.min.z) &&
    Number.isFinite(box.max.x) &&
    Number.isFinite(box.max.y) &&
    Number.isFinite(box.max.z)
  );
}

function isMeshEligibleForStaticBatch(mesh: THREE.Mesh): boolean {
  if (!mesh.isMesh) return false;
  if ((mesh as THREE.Mesh & { isInstancedMesh?: boolean }).isInstancedMesh) return false;
  if ((mesh as THREE.Mesh & { isSkinnedMesh?: boolean }).isSkinnedMesh) return false;
  if ((mesh as THREE.Mesh & { isBatchedMesh?: boolean }).isBatchedMesh) return false;
  if (mesh.userData?.__noveraCoreHelper) return false;
  if (!mesh.visible) return false;
  if (!mesh.frustumCulled) return false;

  // Negative determinant matrices flip triangle winding; BatchedMesh / mixed InstancedMesh
  // assumes consistent determinant sign without per-instance frontFaceCW flipping.
  if (mesh.matrixWorld.determinantAffine() < 0) return false;

  const mat = mesh.material;
  if (!mat || Array.isArray(mat)) return false;
  if ((mat as THREE.ShaderMaterial).isShaderMaterial || (mat as THREE.RawShaderMaterial).isRawShaderMaterial) {
    return false;
  }
  if (mat.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile) return false;
  if (mat.transparent || mat.opacity < 1 || mat.alphaTest > 0) return false;
  if ('transmission' in mat && (mat as THREE.MeshPhysicalMaterial).transmission > 0) return false;
  if ('wireframe' in mat && (mat as THREE.MeshStandardMaterial).wireframe) return false;
  if (mesh.morphTargetInfluences && mesh.morphTargetInfluences.length > 0) return false;
  if (mesh.customDepthMaterial || mesh.customDistanceMaterial) return false;
  if (mesh.onBeforeRender !== THREE.Mesh.prototype.onBeforeRender) return false;

  const geo = mesh.geometry;
  if (!geo || !geo.isBufferGeometry || !geo.attributes.position) return false;
  if (geo.drawRange && (geo.drawRange.start !== 0 || geo.drawRange.count !== Infinity)) return false;
  if (geo.morphAttributes && Object.keys(geo.morphAttributes).length > 0) return false;
  if (!geo.boundingBox) geo.computeBoundingBox();
  if (!geo.boundingSphere) geo.computeBoundingSphere();
  if (!isBoxFinite(geo.boundingBox) || !geo.boundingSphere || !Number.isFinite(geo.boundingSphere.radius)) {
    return false;
  }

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
  const cx = Math.round(x / CELL_SIZE) || 0;
  const cy = Math.round(y / CELL_SIZE) || 0;
  const cz = Math.round(z / CELL_SIZE) || 0;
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
  private shadowWatchers: ShadowWatcherEntry[] = [];
  private activeObjectCount = 0;
  private gpuMemoryEstimateBytes = 0;

  private dirty = false;
  private rebuildTimerId: ReturnType<typeof setTimeout> | null = null;
  private rebuildSeq = 0;
  private disposed = false;
  private onRebuildComplete?: () => void;

  // Per-frame temporary visibility overrides restored immediately in postRender()
  private temporarilyHidden: THREE.Object3D[] = [];
  private lastCulledGroups = 0;

  constructor(
    scene: THREE.Scene,
    scheduler: InitializationScheduler | null = null,
    onRebuildComplete?: () => void,
  ) {
    this.scene = scene;
    this.scheduler = scheduler;
    this.onRebuildComplete = onRebuildComplete;
    this.proxyGroup = new THREE.Group();
    this.proxyGroup.name = '__NoveraSpatialProxyGroup';
    this.proxyGroup.userData.__noveraCoreHelper = true;
    this.proxyGroup.visible = false;
    this.scene.add(this.proxyGroup);
  }

  markDirty(): void {
    this.dirty = true;
  }

  clearExclusions(): void {
    this.dynamicExcluded.clear();
  }

  scheduleRebuild(delayMs = 45): void {
    if (this.disposed) return;
    this.dirty = true;
    if (delayMs <= 0) {
      if (this.rebuildTimerId !== null) {
        globalThis.clearTimeout(this.rebuildTimerId);
        this.rebuildTimerId = null;
      }
      const nodeCount = countSceneNodes(this.scene, INCREMENTAL_SCAN_THRESHOLD);
      if (this.scheduler && nodeCount >= INCREMENTAL_SCAN_THRESHOLD) {
        void this.rebuildIncremental();
      } else {
        this.rebuild();
        this.onRebuildComplete?.();
      }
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
        this.onRebuildComplete?.();
      }
    }, delayMs);
  }

  clearDynamicExclusions(): void {
    this.dynamicExcluded.clear();
  }

  hasWatchedShadowCastersChanged(): boolean {
    if (this.shadowWatchers.length === 0 || this.shadowWatchers.length > 64) {
      return this.shadowWatchers.length > 64;
    }
    let changed = false;
    for (let i = 0; i < this.shadowWatchers.length; i++) {
      const w = this.shadowWatchers[i];
      if (!w.obj.parent) {
        changed = true;
        continue;
      }
      if (w.obj.visible !== w.visibleSnapshot) {
        w.visibleSnapshot = w.obj.visible;
        changed = true;
      }
      if (!matricesEqual(w.obj.matrixWorld.elements, w.matrixSnapshot)) {
        w.matrixSnapshot.set(w.obj.matrixWorld.elements);
        changed = true;
      }
    }
    return changed;
  }

  rebuild(): void {
    if (this.disposed) return;
    this.rebuildSeq++;
    this.dirty = false;
    this.disposeBatches();
    this.cullableGroups = [];
    this.lodNodes = [];
    this.spatialCells.clear();
    this.shadowWatchers = [];
    this.activeObjectCount = 0;

    this.scene.updateMatrixWorld(true);

    const eligibleByCellAndGeo = new Map<string, THREE.Mesh[]>();
    const batchedMeshesSet = new Set<THREE.Mesh>();
    const seenGeos = new Set<THREE.BufferGeometry>();
    const seenTextures = new Set<THREE.Texture>();
    const candidateShadowMeshes: THREE.Mesh[] = [];
    const seenShadowTargets = new Set<THREE.Object3D>();
    const rawGroupEntries: Array<{
      group: THREE.Group;
      worldBox: THREE.Box3;
      boundingSphere: THREE.Sphere;
      descendantCount: number;
      descendantMeshes: THREE.Mesh[];
    }> = [];

    for (const rootChild of this.scene.children) {
      if (rootChild.userData?.__noveraCoreHelper) continue;
      this.scanSubtree(
        rootChild,
        eligibleByCellAndGeo,
        seenGeos,
        seenTextures,
        candidateShadowMeshes,
        seenShadowTargets,
        rawGroupEntries,
      );
    }

    const leftoversByCellAndMat = new Map<string, THREE.Mesh[]>();

    for (const [geoKey, meshes] of eligibleByCellAndGeo.entries()) {
      if (meshes.length >= INSTANCED_DIRECT_THRESHOLD) {
        if (this.buildInstancedProxy(meshes)) {
          for (const m of meshes) batchedMeshesSet.add(m);
        }
      } else {
        this.collectBatchedLeftovers(geoKey, meshes, leftoversByCellAndMat);
      }
    }

    for (const meshes of leftoversByCellAndMat.values()) {
      if (this.buildLeftoverGroup(meshes)) {
        for (const m of meshes) batchedMeshesSet.add(m);
      }
    }

    for (const raw of rawGroupEntries) {
      const unbatchedDescendants: UnbatchedDescendantSnapshot[] = [];
      let tooManyUnbatched = false;
      for (const m of raw.descendantMeshes) {
        if (!batchedMeshesSet.has(m)) {
          if (unbatchedDescendants.length >= MAX_UNBATCHED_GROUP_SNAPSHOTS) {
            tooManyUnbatched = true;
            break;
          }
          unbatchedDescendants.push({
            obj: m,
            matrixSnapshot: new Float32Array(m.matrixWorld.elements),
            childCount: m.children.length,
          });
        }
      }
      if (!tooManyUnbatched) {
        this.cullableGroups.push({
          group: raw.group,
          worldBox: raw.worldBox,
          boundingSphere: raw.boundingSphere,
          matrixSnapshot: new Float32Array(raw.group.matrixWorld.elements),
          directChildCount: raw.group.children.length,
          descendantCount: raw.descendantCount,
          unbatchedDescendants,
        });
      }
    }

    for (const m of candidateShadowMeshes) {
      if (!batchedMeshesSet.has(m)) {
        this.shadowWatchers.push({
          obj: m,
          matrixSnapshot: new Float32Array(m.matrixWorld.elements),
          visibleSnapshot: m.visible,
        });
      }
    }

    this.gpuMemoryEstimateBytes = computeResourceBytes(seenGeos, seenTextures);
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
    const nextLodNodes: THREE.LOD[] = [];
    const nextSpatialCells = new Map<string, number>();
    const eligibleByCellAndGeo = new Map<string, THREE.Mesh[]>();
    const subtreeStats = new Map<
      THREE.Object3D,
      { meshCount: number; hasDynamicOrLight: boolean; meshes: THREE.Mesh[] }
    >();
    const nextShadowWatchers: ShadowWatcherEntry[] = [];
    const seenShadowTargets = new Set<THREE.Object3D>();
    const candidateShadowMeshes: THREE.Mesh[] = [];
    const rawGroupEntries: Array<{
      group: THREE.Group;
      worldBox: THREE.Box3;
      boundingSphere: THREE.Sphere;
      descendantCount: number;
      descendantMeshes: THREE.Mesh[];
    }> = [];
    const seenGeos = new Set<THREE.BufferGeometry>();
    const seenTextures = new Set<THREE.Texture>();
    let nextActiveObjects = 0;

    const scanOk = await this.scheduler.processInBatches(
      orderedNodes,
      (node) => {
        const anyNode = node as THREE.Object3D & {
          isLight?: boolean;
          isCamera?: boolean;
          isSkinnedMesh?: boolean;
          isMesh?: boolean;
          isPoints?: boolean;
          isLine?: boolean;
          isLOD?: boolean;
          geometry?: THREE.BufferGeometry;
          material?: THREE.Material | THREE.Material[];
          target?: THREE.Object3D;
        };

        if (node.visible && (anyNode.isMesh || anyNode.isLight || anyNode.isPoints || anyNode.isLine)) {
          nextActiveObjects++;
        }
        if (anyNode.isLight && node.castShadow) {
          nextShadowWatchers.push({
            obj: node,
            matrixSnapshot: new Float32Array(node.matrixWorld.elements),
            visibleSnapshot: node.visible,
          });
          if (anyNode.target && !seenShadowTargets.has(anyNode.target)) {
            seenShadowTargets.add(anyNode.target);
            nextShadowWatchers.push({
              obj: anyNode.target,
              matrixSnapshot: new Float32Array(anyNode.target.matrixWorld.elements),
              visibleSnapshot: anyNode.target.visible,
            });
          }
        }
        if (anyNode.geometry) seenGeos.add(anyNode.geometry);
        if (anyNode.material) collectMaterialTextures(anyNode.material, seenTextures);

        if (anyNode.isLOD) {
          nextLodNodes.push(node as THREE.LOD);
          subtreeStats.set(node, { meshCount: 0, hasDynamicOrLight: true, meshes: [] });
          return;
        }
        if (anyNode.isLight || anyNode.isCamera || anyNode.isSkinnedMesh) {
          subtreeStats.set(node, { meshCount: 0, hasDynamicOrLight: true, meshes: [] });
          return;
        }

        let meshCount = 0;
        let hasDynamicOrLight = !node.frustumCulled;
        const meshes: THREE.Mesh[] = [];

        if (anyNode.isMesh) {
          const mesh = node as THREE.Mesh;
          meshCount = 1;
          meshes.push(mesh);
          if (mesh.castShadow) candidateShadowMeshes.push(mesh);
          if (this.dynamicExcluded.has(mesh.uuid)) {
            hasDynamicOrLight = true;
          }
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const m of mats) {
            if (
              m &&
              ((m as THREE.ShaderMaterial).isShaderMaterial ||
                (m as THREE.RawShaderMaterial).isRawShaderMaterial ||
                m.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile)
            ) {
              hasDynamicOrLight = true;
              break;
            }
          }
          if (mesh.morphTargetInfluences && mesh.morphTargetInfluences.length > 0) {
            hasDynamicOrLight = true;
          }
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
            const geoKey = `${cellKey}|${mesh.geometry.uuid}|${mat.uuid}|${mesh.castShadow ? 1 : 0}|${mesh.receiveShadow ? 1 : 0}|${mesh.renderOrder}|${mesh.layers.mask}`;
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
            if (!hasDynamicOrLight && st.meshes.length > 0) {
              for (let k = 0; k < st.meshes.length; k++) meshes.push(st.meshes[k]);
            }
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
          if (isBoxFinite(_box3)) {
            const worldBox = _box3.clone();
            const boundingSphere = worldBox.getBoundingSphere(new THREE.Sphere());
            rawGroupEntries.push({
              group: node as THREE.Group,
              worldBox,
              boundingSphere,
              descendantCount: meshCount,
              descendantMeshes: meshes,
            });
          }
        }

        subtreeStats.set(node, {
          meshCount,
          hasDynamicOrLight,
          meshes: hasDynamicOrLight ? [] : meshes,
        });
      },
      {
        fastThreshold: 128,
        minBatchSize: 128,
        priority: 'normal',
        label: 'spatial-scan',
        generation: schedGen,
      },
    );

    if (!scanOk || stale()) return;

    const leftoversByCellAndMat = new Map<string, THREE.Mesh[]>();
    const geoEntries = Array.from(eligibleByCellAndGeo.entries());
    const batchedSet = new Set<THREE.Mesh>();

    const instOk = await this.scheduler.processInBatches(
      geoEntries,
      ([geoKey, meshes]) => {
        if (meshes.length >= INSTANCED_DIRECT_THRESHOLD) {
          const batch = this.createInstancedProxyEntry(meshes);
          if (batch) {
            nextBatches.push(batch);
            for (const m of meshes) batchedSet.add(m);
          }
        } else {
          this.collectBatchedLeftovers(geoKey, meshes, leftoversByCellAndMat);
        }
      },
      {
        fastThreshold: 64,
        minBatchSize: 24,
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
        if (this.buildLeftoverGroup(meshes, nextBatches)) {
          for (const m of meshes) batchedSet.add(m);
        }
      },
      {
        fastThreshold: 24,
        minBatchSize: 6,
        priority: 'low',
        label: 'spatial-batching',
        generation: schedGen,
      },
    );

    if (!batchOk || stale()) {
      for (const b of nextBatches) b.proxy.dispose();
      return;
    }

    const nextCullableGroups: CullableGroupEntry[] = [];
    for (const raw of rawGroupEntries) {
      const unbatchedDescendants: UnbatchedDescendantSnapshot[] = [];
      let tooManyUnbatched = false;
      for (const m of raw.descendantMeshes) {
        if (!batchedSet.has(m)) {
          if (unbatchedDescendants.length >= MAX_UNBATCHED_GROUP_SNAPSHOTS) {
            tooManyUnbatched = true;
            break;
          }
          unbatchedDescendants.push({
            obj: m,
            matrixSnapshot: new Float32Array(m.matrixWorld.elements),
            childCount: m.children.length,
          });
        }
      }
      if (!tooManyUnbatched) {
        nextCullableGroups.push({
          group: raw.group,
          worldBox: raw.worldBox,
          boundingSphere: raw.boundingSphere,
          matrixSnapshot: new Float32Array(raw.group.matrixWorld.elements),
          directChildCount: raw.group.children.length,
          descendantCount: raw.descendantCount,
          unbatchedDescendants,
        });
      }
    }

    for (const m of candidateShadowMeshes) {
      if (!batchedSet.has(m)) {
        nextShadowWatchers.push({
          obj: m,
          matrixSnapshot: new Float32Array(m.matrixWorld.elements),
          visibleSnapshot: m.visible,
        });
      }
    }

    // Atomic commit of newly constructed proxies & spatial cells
    this.disposeBatches();
    this.cullableGroups = nextCullableGroups;
    this.lodNodes = nextLodNodes;
    this.spatialCells = nextSpatialCells;
    this.shadowWatchers = nextShadowWatchers;
    this.activeObjectCount = nextActiveObjects;
    this.gpuMemoryEstimateBytes = computeResourceBytes(seenGeos, seenTextures);
    for (const b of nextBatches) {
      this.proxyGroup.add(b.proxy);
      this.batches.push(b);
    }
    this.onRebuildComplete?.();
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
      const matKey = `${cellKey}|${mat.uuid}|${m.castShadow ? 1 : 0}|${m.receiveShadow ? 1 : 0}|${m.renderOrder}|${m.layers.mask}|${sig}`;
      let arr = leftoversByCellAndMat.get(matKey);
      if (!arr) {
        arr = [];
        leftoversByCellAndMat.set(matKey, arr);
      }
      arr.push(m);
    }
  }

  private buildLeftoverGroup(meshes: THREE.Mesh[], targetList?: ProxyBatch[]): boolean {
    if (meshes.length < MIN_BATCHED_MESH) return false;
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
      if (!entry) return false;
      if (targetList) {
        targetList.push(entry);
      } else {
        this.proxyGroup.add(entry.proxy);
        this.batches.push(entry);
      }
      return true;
    }
    return this.createBatchedMeshChunks(meshes, targetList);
  }

  private createInstancedProxyEntry(meshes: THREE.Mesh[]): ProxyBatch | null {
    if (meshes.length < MIN_INSTANCED_BATCH) return null;
    const first = meshes[0];
    const instMesh = new THREE.InstancedMesh(first.geometry, first.material, meshes.length);
    instMesh.userData.__noveraCoreHelper = true;
    instMesh.castShadow = first.castShadow;
    instMesh.receiveShadow = first.receiveShadow;
    instMesh.renderOrder = first.renderOrder;
    instMesh.layers.mask = first.layers.mask;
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

  private buildInstancedProxy(meshes: THREE.Mesh[]): boolean {
    const entry = this.createInstancedProxyEntry(meshes);
    if (!entry) return false;
    this.proxyGroup.add(entry.proxy);
    this.batches.push(entry);
    return true;
  }

  private scanSubtree(
    node: THREE.Object3D,
    eligibleByCellAndGeo: Map<string, THREE.Mesh[]>,
    seenGeos: Set<THREE.BufferGeometry>,
    seenTextures: Set<THREE.Texture>,
    candidateShadowMeshes: THREE.Mesh[],
    seenShadowTargets: Set<THREE.Object3D>,
    rawGroupEntries: Array<{
      group: THREE.Group;
      worldBox: THREE.Box3;
      boundingSphere: THREE.Sphere;
      descendantCount: number;
      descendantMeshes: THREE.Mesh[];
    }>,
  ): { meshCount: number; hasDynamicOrLight: boolean; meshes: THREE.Mesh[] } {
    if (node.userData?.__noveraCoreHelper) {
      return { meshCount: 0, hasDynamicOrLight: true, meshes: [] };
    }

    const anyNode = node as THREE.Object3D & {
      isLight?: boolean;
      isCamera?: boolean;
      isSkinnedMesh?: boolean;
      isMesh?: boolean;
      isPoints?: boolean;
      isLine?: boolean;
      isLOD?: boolean;
      geometry?: THREE.BufferGeometry;
      material?: THREE.Material | THREE.Material[];
      target?: THREE.Object3D;
    };

    if (node.visible && (anyNode.isMesh || anyNode.isLight || anyNode.isPoints || anyNode.isLine)) {
      this.activeObjectCount++;
    }
    if (anyNode.geometry) seenGeos.add(anyNode.geometry);
    if (anyNode.material) collectMaterialTextures(anyNode.material, seenTextures);

    // Never merge or batch children inside a THREE.LOD node — preserve native LOD switching
    if (anyNode.isLOD) {
      this.lodNodes.push(node as THREE.LOD);
      return { meshCount: 0, hasDynamicOrLight: true, meshes: [] };
    }

    if (anyNode.isLight || anyNode.isCamera || anyNode.isSkinnedMesh) {
      if (anyNode.isLight && node.castShadow) {
        this.shadowWatchers.push({
          obj: node,
          matrixSnapshot: new Float32Array(node.matrixWorld.elements),
          visibleSnapshot: node.visible,
        });
        if (anyNode.target && !seenShadowTargets.has(anyNode.target)) {
          seenShadowTargets.add(anyNode.target);
          this.shadowWatchers.push({
            obj: anyNode.target,
            matrixSnapshot: new Float32Array(anyNode.target.matrixWorld.elements),
            visibleSnapshot: anyNode.target.visible,
          });
        }
      }
      return { meshCount: 0, hasDynamicOrLight: true, meshes: [] };
    }

    let meshCount = 0;
    let hasDynamicOrLight = !node.frustumCulled;
    const meshes: THREE.Mesh[] = [];

    if (anyNode.isMesh) {
      const mesh = node as THREE.Mesh;
      meshCount = 1;
      meshes.push(mesh);
      if (mesh.castShadow) candidateShadowMeshes.push(mesh);
      if (this.dynamicExcluded.has(mesh.uuid)) {
        hasDynamicOrLight = true;
      }
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        if (
          m &&
          ((m as THREE.ShaderMaterial).isShaderMaterial ||
            (m as THREE.RawShaderMaterial).isRawShaderMaterial ||
            m.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile)
        ) {
          hasDynamicOrLight = true;
          break;
        }
      }
      if (mesh.morphTargetInfluences && mesh.morphTargetInfluences.length > 0) {
        hasDynamicOrLight = true;
      }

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
        const geoKey = `${cellKey}|${mesh.geometry.uuid}|${mat.uuid}|${mesh.castShadow ? 1 : 0}|${mesh.receiveShadow ? 1 : 0}|${mesh.renderOrder}|${mesh.layers.mask}`;
        let list = eligibleByCellAndGeo.get(geoKey);
        if (!list) {
          list = [];
          eligibleByCellAndGeo.set(geoKey, list);
        }
        list.push(mesh);
      }
    }

    for (const child of node.children) {
      const res = this.scanSubtree(
        child,
        eligibleByCellAndGeo,
        seenGeos,
        seenTextures,
        candidateShadowMeshes,
        seenShadowTargets,
        rawGroupEntries,
      );
      meshCount += res.meshCount;
      if (res.hasDynamicOrLight) hasDynamicOrLight = true;
      if (!hasDynamicOrLight && res.meshes.length > 0) {
        for (let k = 0; k < res.meshes.length; k++) meshes.push(res.meshes[k]);
      }
    }

    if (
      (node as THREE.Group).isGroup &&
      node.visible &&
      !hasDynamicOrLight &&
      meshCount >= MIN_GROUP_DESCENDANTS_FOR_CULL
    ) {
      _box3.setFromObject(node);
      if (isBoxFinite(_box3)) {
        const worldBox = _box3.clone();
        const boundingSphere = worldBox.getBoundingSphere(new THREE.Sphere());
        rawGroupEntries.push({
          group: node as THREE.Group,
          worldBox,
          boundingSphere,
          descendantCount: meshCount,
          descendantMeshes: meshes,
        });
      }
    }

    return { meshCount, hasDynamicOrLight, meshes: hasDynamicOrLight ? [] : meshes };
  }

  private createBatchedMeshChunks(
    meshes: THREE.Mesh[],
    targetList?: ProxyBatch[],
  ): boolean {
    let createdAny = false;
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
        batched.layers.mask = first.layers.mask;
        batched.frustumCulled = true;
        // Static opaque spatial cells are already frustum-culled at the cell level in preRender().
        // Disabling per-frame BatchedMesh sorting & per-instance frustum culling avoids re-uploading
        // the R32UI _indirectTexture twice per shadow/render frame during continuous camera motion.
        batched.sortObjects = false;
        batched.perObjectFrustumCulled = false;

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
        createdAny = true;
      } catch {
        // Incompatible custom BufferGeometry layout; gracefully skip batching for this chunk
      }
    }
    return createdAny;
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
      this.scheduleRebuild(60);
    }

    const perspCam = (camera as THREE.PerspectiveCamera).isPerspectiveCamera
      ? (camera as THREE.PerspectiveCamera)
      : null;
    const tanHalfFov = perspCam ? Math.tan((perspCam.fov * Math.PI) / 360) : 0;
    // Precompute subpixel distance factor once per frame: cull when dist > radius * invSubpixelFactor
    const invSubpixelFactor =
      perspCam && tanHalfFov > 0
        ? (viewportHeightPx * 0.5) / (SUBPIXEL_CULL_RADIUS_PX * tanHalfFov)
        : 0;
    const invSubpixelFactorSq = invSubpixelFactor * invSubpixelFactor;

    if (allowGroupFrustumCull || this.batches.length > 0) {
      camera.updateMatrixWorld();
      _projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      _frustum.setFromProjectionMatrix(_projScreenMatrix);
    }

    // 1. Validate & activate static InstancedMesh / BatchedMesh proxies first so any dynamic
    //    descendant mutations also protect parent CullableGroups from stale-bounds culling.
    let anyBatchInvalidated = false;
    if (!allowBatching || this.batches.length === 0) {
      this.proxyGroup.visible = false;
    } else {
      let activeBatchCount = 0;
      for (let b = 0; b < this.batches.length; b++) {
        const batch = this.batches[b];
        if (batch.invalidated) {
          batch.proxy.visible = false;
          anyBatchInvalidated = true;
          continue;
        }

        let valid = true;
        for (let s = 0; s < batch.sources.length; s++) {
          const src = batch.sources[s];
          const m = src.mesh;
          if (
            !m.parent ||
            !m.frustumCulled ||
            !hasVisibleAncestorChain(m) ||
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
          anyBatchInvalidated = true;
          this.scheduleRebuild(120);
          continue;
        }

        let proxyVisible = true;
        if (allowGroupFrustumCull && !batch.worldBox.isEmpty()) {
          if (!_frustum.intersectsBox(batch.worldBox)) {
            proxyVisible = false;
          } else if (invSubpixelFactorSq > 0 && batch.boundingSphere.radius > 0) {
            const r = batch.boundingSphere.radius;
            const distSq = camera.position.distanceToSquared(batch.boundingSphere.center);
            if (distSq > r * r * 16 && distSq > r * r * invSubpixelFactorSq) {
              proxyVisible = false;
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

    // 2. Hierarchical group frustum & sub-pixel relevance culling (squared distance, zero Math.sqrt)
    if (allowGroupFrustumCull && !anyBatchInvalidated && this.cullableGroups.length > 0) {
      for (let i = 0; i < this.cullableGroups.length; i++) {
        const entry = this.cullableGroups[i];
        if (!entry.group.parent || !hasVisibleAncestorChain(entry.group)) continue;
        if (entry.group.children.length !== entry.directChildCount) {
          this.scheduleRebuild(120);
          continue;
        }
        if (!matricesEqual(entry.group.matrixWorld.elements, entry.matrixSnapshot)) continue;

        let descendantMoved = false;
        for (let d = 0; d < entry.unbatchedDescendants.length; d++) {
          const desc = entry.unbatchedDescendants[d];
          if (
            !desc.obj.parent ||
            !desc.obj.frustumCulled ||
            desc.obj.children.length !== desc.childCount ||
            !matricesEqual(desc.obj.matrixWorld.elements, desc.matrixSnapshot)
          ) {
            descendantMoved = true;
            break;
          }
        }
        if (descendantMoved) {
          this.scheduleRebuild(120);
          continue;
        }

        let culled = !_frustum.intersectsBox(entry.worldBox);
        if (!culled && invSubpixelFactorSq > 0 && entry.boundingSphere.radius > 0) {
          const r = entry.boundingSphere.radius;
          const distSq = camera.position.distanceToSquared(entry.boundingSphere.center);
          if (distSq > r * r * 16 && distSq > r * r * invSubpixelFactorSq) {
            culled = true;
          }
        }

        if (culled) {
          entry.group.visible = false;
          this.temporarilyHidden.push(entry.group);
          this.lastCulledGroups++;
        }
      }
    }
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
      activeObjects: this.activeObjectCount,
      gpuMemoryEstimateBytes: this.gpuMemoryEstimateBytes,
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
    this.shadowWatchers = [];
    this.dynamicExcluded.clear();
    this.scene.remove(this.proxyGroup);
  }
}

function collectMaterialTextures(
  material: THREE.Material | THREE.Material[],
  out: Set<THREE.Texture>,
): void {
  const mats = Array.isArray(material) ? material : [material];
  for (let i = 0; i < mats.length; i++) {
    const record = mats[i] as unknown as Record<string, unknown>;
    for (const val of Object.values(record)) {
      if (val && typeof val === 'object' && 'isTexture' in val && (val as THREE.Texture).isTexture) {
        out.add(val as THREE.Texture);
      }
    }
  }
}

function computeResourceBytes(
  geometries: Set<THREE.BufferGeometry>,
  textures: Set<THREE.Texture>,
): number {
  let bytes = 0;
  for (const geo of geometries) {
    for (const attr of Object.values(geo.attributes)) {
      const arr = (attr as THREE.BufferAttribute)?.array as ArrayBufferView | undefined;
      if (arr?.byteLength) bytes += arr.byteLength;
    }
    const idxArr = geo.index?.array as ArrayBufferView | undefined;
    if (idxArr?.byteLength) bytes += idxArr.byteLength;
  }
  for (const tex of textures) {
    const img = tex.image as { width?: number; height?: number } | undefined;
    if (img?.width && img?.height) {
      const mipFactor = tex.generateMipmaps ? 1.33 : 1;
      bytes += Math.round(img.width * img.height * 4 * mipFactor);
    }
  }
  return bytes;
}
