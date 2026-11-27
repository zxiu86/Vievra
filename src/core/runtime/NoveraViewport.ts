import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { AppSettings, SerializedFog, SerializedSceneObject, Vec3 } from '../types';
import { InitializationScheduler } from './InitializationScheduler';
import {
  AdaptiveResolutionController,
  PerformanceMonitor,
  type PerformanceDiagnostics,
} from './PerformanceMonitor';
import { SpatialOptimizer } from './SpatialOptimizer';

if (THREE.Cache) {
  THREE.Cache.enabled = true;
}

function detectSoftwareGl(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function detectMobileHardware(): boolean {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return false;
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)) return true;
  return navigator.maxTouchPoints > 1 && Math.min(window.innerWidth, window.innerHeight) < 1024;
}

export function disposeObject3DResources(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  const disposableNodes: Array<{ dispose: () => void }> = [];

  root.traverse((obj) => {
    const anyObj = obj as THREE.Object3D & {
      geometry?: THREE.BufferGeometry;
      material?: THREE.Material | THREE.Material[];
      isInstancedMesh?: boolean;
      isBatchedMesh?: boolean;
      dispose?: () => void;
    };
    if ((anyObj.isInstancedMesh || anyObj.isBatchedMesh) && typeof anyObj.dispose === 'function') {
      disposableNodes.push(anyObj as { dispose: () => void });
    }
    if (anyObj.geometry && !anyObj.isBatchedMesh) {
      geometries.add(anyObj.geometry);
    }
    if (anyObj.material) {
      const mats = Array.isArray(anyObj.material) ? anyObj.material : [anyObj.material];
      for (const m of mats) {
        materials.add(m);
        const record = m as unknown as Record<string, unknown>;
        for (const val of Object.values(record)) {
          if (val && typeof val === 'object' && 'isTexture' in val && (val as THREE.Texture).isTexture) {
            textures.add(val as THREE.Texture);
          }
        }
      }
    }
  });

  for (const node of disposableNodes) {
    node.dispose();
  }
  for (const tex of textures) {
    tex.dispose();
  }
  for (const mat of materials) {
    mat.dispose();
  }
  for (const geo of geometries) {
    geo.dispose();
  }
}

interface UpdateListener {
  id: string;
  extensionId: string;
  fn: (delta: number, elapsed: number) => void;
  onError: (err: unknown) => void;
}

const DEFAULT_VOID_BG = '#090b10';

/**
 * Shared Three.js host viewport for NOVERA.
 *
 * Guarantees:
 * - Starts 100% empty (zero lights, zero skybox, zero terrain, zero default objects).
 * - Never intercepts or alters extension Three.js logic, materials, geometries, or lights.
 * - Provides viewing-only camera OrbitControls (touch & mouse), resize handling,
 *   continuous update loop when extensions subscribe via `onUpdate`, and on-demand rendering otherwise.
 * - Core runtime performance systems: time-sliced initialization scheduler, spatial partitioning,
 *   hierarchical & sub-pixel culling, LOD protection, non-destructive InstancedMesh/BatchedMesh batching,
 *   stationary shadow map caching, adaptive render resolution, staged shader prep, and diagnostics.
 */
export class NoveraViewport {
  readonly isSoftwareGl: boolean;
  readonly isMobile: boolean;
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;

  private container: HTMLElement;
  private resizeObserver: ResizeObserver;
  private gridHelper: THREE.GridHelper | null = null;
  private settings: AppSettings = { showReferenceGrid: false };

  private updateListeners = new Map<string, UpdateListener>();
  private cachedListeners: UpdateListener[] = [];
  private listenersDirty = false;
  private lastFrameTimeMs = 0;
  private elapsedSeconds = 0;

  private frameId = 0;
  private renderBusy = false;
  private renderDirty = false;
  private disposed = false;
  private isTabHidden = false;
  private viewportHeightPx = 720;

  private initScheduler: InitializationScheduler;
  private spatialOptimizer: SpatialOptimizer;
  private perfMonitor: PerformanceMonitor;
  private resolutionController: AdaptiveResolutionController;

  private shadowDirty = true;
  private shadowUpdateCounter = 0;
  private lastShadowSignature = '';
  private shaderPrepTimerId: number | null = null;
  private shaderPrepPending = false;
  private lastDomAttrSyncMs = 0;
  private lastSceneScanMs = 0;
  private cachedActiveObjects = 0;
  private cachedGpuMemoryBytes = 0;
  private lastSyncedDrawCalls = -1;
  private lastSyncedTriangles = -1;

  private worldMutationVersion = 0;
  private cachedExportVersion = -1;
  private cachedExportedObjects: SerializedSceneObject[] = [];

  private activeTaggingExtensionId: string | null = null;
  private onSceneChildAdded: (event: { child: THREE.Object3D }) => void;
  private onSceneChildRemoved: (event: { child: THREE.Object3D }) => void;
  private onWindowResize: () => void;
  private onVisibilityChange: () => void;
  private restoreLoadingManager: (() => void) | null = null;

  constructor(container: HTMLElement, initialSettings: AppSettings = { showReferenceGrid: false }) {
    this.container = container;
    this.settings = { ...initialSettings };
    this.isSoftwareGl = detectSoftwareGl();
    this.isMobile = detectMobileHardware();
    this.isTabHidden = typeof document !== 'undefined' ? Boolean(document.hidden) : false;

    const maxDpr = this.isSoftwareGl
      ? 1
      : Math.min(window.devicePixelRatio || 1, this.isMobile ? 1.5 : 2.0);

    this.resolutionController = new AdaptiveResolutionController(maxDpr, {
      minPixelRatio: this.isSoftwareGl ? 1 : 0.75,
      maxPixelRatio: maxDpr,
      downgradeThresholdMs: this.isMobile ? 25 : 23,
      upgradeThresholdMs: 13.5,
      downgradeFramesRequired: 18,
      upgradeFramesRequired: 80,
      cooldownFrames: 45,
    });

    this.perfMonitor = new PerformanceMonitor(
      this.isSoftwareGl,
      this.isMobile,
      this.resolutionController.getPixelRatio(),
    );

    this.initScheduler = new InitializationScheduler({
      sliceBudgetMs: this.isMobile || this.isSoftwareGl ? 4.5 : 7,
      preferRafYield: false,
    });

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
      stencil: false,
      preserveDrawingBuffer: true,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.setPixelRatio(this.resolutionController.getPixelRatio());
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // Core optimization: only regenerate shadow maps when scene/lights actually mutate
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;

    const rect = container.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width || window.innerWidth));
    const height = Math.max(1, Math.floor(rect.height || window.innerHeight));
    this.viewportHeightPx = height;
    this.renderer.setSize(width, height);
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.touchAction = 'none';
    this.renderer.domElement.setAttribute('data-testid', 'novera-webgl-canvas');
    container.appendChild(this.renderer.domElement);

    // 100% Empty Scene — NO lights, NO ground, NO skybox, NO default objects
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(DEFAULT_VOID_BG);

    this.spatialOptimizer = new SpatialOptimizer(this.scene, this.initScheduler);

    // Tag newly added direct children strictly for save/restore deduplication when an extension is activating
    this.onSceneChildAdded = (event) => {
      if (event.child.userData?.__noveraCoreHelper) return;
      if (this.activeTaggingExtensionId) {
        event.child.userData.__noveraExtensionId = this.activeTaggingExtensionId;
      }
      this.worldMutationVersion++;
      this.shadowDirty = true;
      this.spatialOptimizer.scheduleRebuild(45);
      this.scheduleShaderPrep();
      this.requestRender();
    };
    this.onSceneChildRemoved = (event) => {
      if (event.child.userData?.__noveraCoreHelper) return;
      this.worldMutationVersion++;
      this.shadowDirty = true;
      this.spatialOptimizer.scheduleRebuild(45);
      this.requestRender();
    };
    this.scene.addEventListener('childadded', this.onSceneChildAdded);
    this.scene.addEventListener('childremoved', this.onSceneChildRemoved);

    this.camera = new THREE.PerspectiveCamera(50, width / height, 0.1, 20000);
    this.camera.position.set(14, 10, 18);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = !this.isSoftwareGl;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 0.5;
    this.controls.maxDistance = 15000;
    this.controls.touches = {
      ONE: THREE.TOUCH.ROTATE,
      TWO: THREE.TOUCH.DOLLY_PAN,
    };

    this.controls.addEventListener('change', () => {
      this.requestRender();
    });

    this.hookAsyncAssetLoading();
    this.applySettings(this.settings);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);
    this.onWindowResize = () => this.handleResize();
    window.addEventListener('resize', this.onWindowResize);

    this.onVisibilityChange = () => {
      if (this.disposed) return;
      this.isTabHidden = typeof document !== 'undefined' ? Boolean(document.hidden) : false;
      if (this.isTabHidden) {
        cancelAnimationFrame(this.frameId);
        clearTimeout(this.frameId);
        if (this.renderBusy) {
          this.renderBusy = false;
          if (this.updateListeners.size > 0) {
            this.renderDirty = true;
          }
        }
      } else {
        this.lastFrameTimeMs = performance.now();
        if (this.renderDirty || this.updateListeners.size > 0) {
          this.requestRender();
        }
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibilityChange);
    }

    this.requestRender();
  }

  private hookAsyncAssetLoading(): void {
    const mgr = THREE.DefaultLoadingManager;
    const prevOnLoad = mgr.onLoad;
    const prevOnProgress = mgr.onProgress;

    mgr.onLoad = () => {
      prevOnLoad?.();
      if (this.disposed) return;
      this.worldMutationVersion++;
      this.shadowDirty = true;
      this.spatialOptimizer.scheduleRebuild(40);
      this.scheduleShaderPrep();
      this.requestRender();
    };

    mgr.onProgress = (url, loaded, total) => {
      prevOnProgress?.(url, loaded, total);
      if (this.disposed) return;
      if (loaded === total) {
        this.requestRender();
      }
    };

    this.restoreLoadingManager = () => {
      mgr.onLoad = prevOnLoad;
      mgr.onProgress = prevOnProgress;
    };
  }

  private scheduleShaderPrep(): void {
    if (this.disposed || this.isSoftwareGl || this.shaderPrepPending) return;
    this.shaderPrepPending = true;
    const gen = this.initScheduler.getGeneration();
    this.shaderPrepTimerId = window.setTimeout(() => {
      this.shaderPrepTimerId = null;
      this.shaderPrepPending = false;
      if (this.disposed || this.isTabHidden) return;
      void this.initScheduler.schedule(
        () => {
          if (this.disposed || this.isTabHidden) return;
          const anyRenderer = this.renderer as THREE.WebGLRenderer & {
            compileAsync?: (scene: THREE.Object3D, camera: THREE.Camera) => Promise<THREE.Object3D>;
          };
          if (typeof anyRenderer.compileAsync === 'function') {
            void anyRenderer.compileAsync(this.scene, this.camera).catch(() => {
              // Ignore compileAsync cancellation when objects are removed mid-compile
            });
          }
        },
        { priority: 'low', label: 'shader-prep', generation: gen },
      );
    }, 32);
  }

  setActiveTaggingExtension(extId: string | null): void {
    this.activeTaggingExtensionId = extId;
  }

  cancelPendingInit(): void {
    this.initScheduler.cancelPending();
    if (this.shaderPrepTimerId !== null) {
      window.clearTimeout(this.shaderPrepTimerId);
      this.shaderPrepTimerId = null;
      this.shaderPrepPending = false;
    }
  }

  notifySceneUpdated(): void {
    if (this.disposed) return;
    this.worldMutationVersion++;
    this.shadowDirty = true;
    this.lastShadowSignature = '';
    this.spatialOptimizer.scheduleRebuild(0);
    this.scheduleShaderPrep();
    this.requestRender();
  }

  notifyWorldStopped(): void {
    if (this.disposed) return;
    this.worldMutationVersion++;
    this.shadowDirty = true;
    this.lastShadowSignature = '';
    this.renderer.renderLists?.dispose?.();
    this.spatialOptimizer.markDirty();
    this.spatialOptimizer.scheduleRebuild(30);
    this.requestRender();
  }

  recordStartupMetrics(metrics: { worldInitMs?: number; assetPrepMs?: number }): void {
    if (this.disposed) return;
    this.perfMonitor.setStartupMetrics({
      ...metrics,
      schedulerPendingTasks: this.initScheduler.getPendingCount(),
    });
    this.syncDomDiagnostics();
  }

  getDiagnostics(): PerformanceDiagnostics {
    return this.perfMonitor.getDiagnostics();
  }

  applySettings(next: Partial<AppSettings>): void {
    this.settings = { ...this.settings, ...next };
    if (this.settings.showReferenceGrid) {
      if (!this.gridHelper) {
        this.gridHelper = new THREE.GridHelper(100, 50, 0x3b4454, 0x1e2430);
        this.gridHelper.userData.__noveraCoreHelper = true;
        this.scene.add(this.gridHelper);
      }
      this.gridHelper.visible = true;
    } else if (this.gridHelper) {
      this.scene.remove(this.gridHelper);
      this.gridHelper.geometry.dispose();
      (this.gridHelper.material as THREE.Material).dispose();
      this.gridHelper = null;
    }
    this.requestRender();
  }

  getSettings(): AppSettings {
    return { ...this.settings };
  }

  registerUpdate(
    extensionId: string,
    fn: (delta: number, elapsed: number) => void,
    onError: (err: unknown) => void,
  ): () => void {
    const id = `${extensionId}_${Math.random().toString(36).slice(2, 8)}`;
    const wasEmpty = this.updateListeners.size === 0;
    this.updateListeners.set(id, { id, extensionId, fn, onError });
    this.listenersDirty = true;
    if (wasEmpty) {
      this.lastFrameTimeMs = performance.now();
      this.requestRender();
    }
    return () => {
      if (this.updateListeners.delete(id)) {
        this.listenersDirty = true;
      }
    };
  }

  removeUpdatesForExtension(extensionId: string): void {
    let removed = false;
    for (const [id, entry] of this.updateListeners.entries()) {
      if (entry.extensionId === extensionId) {
        this.updateListeners.delete(id);
        removed = true;
      }
    }
    if (removed) {
      this.listenersDirty = true;
    }
  }

  getUserObjectCount(): number {
    let count = 0;
    for (const child of this.scene.children) {
      if (!child.userData?.__noveraCoreHelper) count++;
    }
    return count;
  }

  resetCamera(): void {
    this.camera.position.set(14, 10, 18);
    this.controls.target.set(0, 0, 0);
    this.controls.update();
    this.requestRender();
  }

  setCameraPose(position: Vec3, target: Vec3, fov = 50): void {
    this.camera.position.set(position.x, position.y, position.z);
    this.controls.target.set(target.x, target.y, target.z);
    this.camera.fov = fov;
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.requestRender();
  }

  getCameraPose(): { position: Vec3; target: Vec3; fov: number } {
    return {
      position: {
        x: Math.round(this.camera.position.x * 1000) / 1000,
        y: Math.round(this.camera.position.y * 1000) / 1000,
        z: Math.round(this.camera.position.z * 1000) / 1000,
      },
      target: {
        x: Math.round(this.controls.target.x * 1000) / 1000,
        y: Math.round(this.controls.target.y * 1000) / 1000,
        z: Math.round(this.controls.target.z * 1000) / 1000,
      },
      fov: this.camera.fov,
    };
  }

  clearWorld(): void {
    this.cancelPendingInit();
    this.spatialOptimizer.dispose();
    const toRemove = this.scene.children.filter((c) => !c.userData?.__noveraCoreHelper);
    for (const obj of toRemove) {
      this.scene.remove(obj);
      disposeObject3DResources(obj);
    }
    this.scene.fog = null;
    if (this.scene.environment) {
      this.scene.environment.dispose?.();
      this.scene.environment = null;
    }
    if (this.scene.background && (this.scene.background as THREE.Texture).isTexture) {
      (this.scene.background as THREE.Texture).dispose();
    }
    this.scene.background = new THREE.Color(DEFAULT_VOID_BG);
    this.renderer.renderLists?.dispose?.();
    THREE.Cache?.clear?.();
    this.spatialOptimizer = new SpatialOptimizer(this.scene, this.initScheduler);
    this.worldMutationVersion++;
    this.cachedExportVersion = -1;
    this.cachedExportedObjects = [];
    this.shadowDirty = true;
    this.lastShadowSignature = '';
    this.cachedActiveObjects = 0;
    this.cachedGpuMemoryBytes = 0;
    this.resolutionController.reset();
    if (!this.isSoftwareGl) {
      this.renderer.setPixelRatio(this.resolutionController.getPixelRatio());
    }
    this.requestRender();
  }

  exportWorldState(options: { skipActiveExtensionObjects?: boolean; activeExtensionIds?: Set<string> } = {}): {
    sceneBackground: string | null;
    sceneFog: SerializedFog | null;
    sceneObjects: SerializedSceneObject[];
  } {
    let sceneObjects: SerializedSceneObject[];

    if (
      !options.skipActiveExtensionObjects &&
      this.cachedExportVersion === this.worldMutationVersion
    ) {
      sceneObjects = this.cachedExportedObjects;
    } else {
      sceneObjects = [];
      for (const child of this.scene.children) {
        if (child.userData?.__noveraCoreHelper) continue;
        const ownerId =
          typeof child.userData?.__noveraExtensionId === 'string'
            ? child.userData.__noveraExtensionId
            : undefined;
        // During background autosave, active extensions reconstruct their scene graph live on load,
        // so skip multi-megabyte synchronous child.toJSON() serialization unless saving manually/exporting.
        if (
          options.skipActiveExtensionObjects &&
          ownerId &&
          options.activeExtensionIds?.has(ownerId)
        ) {
          continue;
        }
        try {
          sceneObjects.push({
            uuid: child.uuid,
            ownerExtensionId: ownerId,
            json: child.toJSON() as unknown as Record<string, unknown>,
          });
        } catch {
          // Skip objects with custom non-serializable shader/external references
        }
      }
      if (!options.skipActiveExtensionObjects) {
        this.cachedExportVersion = this.worldMutationVersion;
        this.cachedExportedObjects = sceneObjects;
      }
    }

    let sceneBackground: string | null = null;
    if (this.scene.background instanceof THREE.Color) {
      sceneBackground = `#${this.scene.background.getHexString()}`;
    }

    let sceneFog: SerializedFog | null = null;
    if (this.scene.fog instanceof THREE.Fog) {
      sceneFog = {
        type: 'fog',
        color: `#${this.scene.fog.color.getHexString()}`,
        near: this.scene.fog.near,
        far: this.scene.fog.far,
      };
    } else if (this.scene.fog instanceof THREE.FogExp2) {
      sceneFog = {
        type: 'fogExp2',
        color: `#${this.scene.fog.color.getHexString()}`,
        density: this.scene.fog.density,
      };
    }

    return { sceneBackground, sceneFog, sceneObjects };
  }

  restoreWorldState(
    state: {
      sceneBackground: string | null;
      sceneFog: SerializedFog | null;
      sceneObjects: SerializedSceneObject[];
    },
    activeExtensionIds: Set<string>,
  ): void {
    this.clearWorld();

    if (state.sceneBackground) {
      this.scene.background = new THREE.Color(state.sceneBackground);
    }
    if (state.sceneFog) {
      if (state.sceneFog.type === 'fog') {
        this.scene.fog = new THREE.Fog(
          state.sceneFog.color,
          state.sceneFog.near ?? 10,
          state.sceneFog.far ?? 1000,
        );
      } else {
        this.scene.fog = new THREE.FogExp2(
          state.sceneFog.color,
          state.sceneFog.density ?? 0.002,
        );
      }
    }

    const loader = new THREE.ObjectLoader();
    for (const item of state.sceneObjects) {
      // Objects owned by active extensions will be recreated live with their scripts/onUpdate loops
      if (item.ownerExtensionId && activeExtensionIds.has(item.ownerExtensionId)) {
        continue;
      }
      try {
        const obj = loader.parse(item.json);
        if (item.ownerExtensionId) {
          obj.userData.__noveraExtensionId = item.ownerExtensionId;
        }
        this.scene.add(obj);
      } catch {
        // Ignore malformed snapshot entry
      }
    }

    this.worldMutationVersion++;
    this.shadowDirty = true;
    this.spatialOptimizer.scheduleRebuild(30);
    this.requestRender();
  }

  requestRender(): void {
    if (this.disposed) return;
    if (this.isTabHidden) {
      this.renderDirty = true;
      return;
    }
    if (this.renderBusy) {
      this.renderDirty = true;
      return;
    }
    this.renderBusy = true;
    this.frameId = requestAnimationFrame(() => this.performFrame());
  }

  private computeShadowCasterSignature(): string {
    let h1 = 2166136261;
    let h2 = 0x9e3779b9;
    let count = 0;

    const stack: THREE.Object3D[] = [];
    for (let i = this.scene.children.length - 1; i >= 0; i--) {
      const c = this.scene.children[i];
      if (!c.userData?.__noveraCoreHelper) stack.push(c);
    }

    while (stack.length > 0) {
      const obj = stack.pop()!;
      if (!obj.visible || obj.userData?.__noveraCoreHelper) continue;
      const anyObj = obj as THREE.Object3D & { isLight?: boolean; isMesh?: boolean };
      if ((anyObj.isLight || anyObj.isMesh) && obj.castShadow) {
        count++;
        const el = obj.matrixWorld.elements;
        for (let i = 0; i < 16; i += 2) {
          const q = Math.round(el[i] * 1000);
          const r = Math.round(el[i + 1] * 1000);
          h1 = Math.imul(h1 ^ q, 16777619) >>> 0;
          h2 = Math.imul(h2 ^ r, 2246822519) >>> 0;
        }
      }
      for (let i = obj.children.length - 1; i >= 0; i--) {
        stack.push(obj.children[i]);
      }
    }

    return `${count}:${h1.toString(36)}:${h2.toString(36)}`;
  }

  private estimateSceneResourceStats(): { activeObjects: number; gpuMemoryEstimateBytes: number } {
    const geometries = new Set<THREE.BufferGeometry>();
    const textures = new Set<THREE.Texture>();
    let activeObjects = 0;

    const stack: THREE.Object3D[] = [];
    for (let i = this.scene.children.length - 1; i >= 0; i--) {
      const c = this.scene.children[i];
      if (!c.userData?.__noveraCoreHelper) stack.push(c);
    }

    while (stack.length > 0) {
      const obj = stack.pop()!;
      if (!obj.visible) continue;
      if (!obj.userData?.__noveraCoreHelper) {
        const anyObj = obj as THREE.Object3D & {
          isMesh?: boolean;
          isLight?: boolean;
          isPoints?: boolean;
          isLine?: boolean;
          geometry?: THREE.BufferGeometry;
          material?: THREE.Material | THREE.Material[];
        };
        if (anyObj.isMesh || anyObj.isLight || anyObj.isPoints || anyObj.isLine) {
          activeObjects++;
        }
        if (anyObj.geometry) {
          geometries.add(anyObj.geometry);
        }
        if (anyObj.material) {
          const mats = Array.isArray(anyObj.material) ? anyObj.material : [anyObj.material];
          for (const m of mats) {
            const record = m as unknown as Record<string, unknown>;
            for (const val of Object.values(record)) {
              if (val && typeof val === 'object' && 'isTexture' in val && (val as THREE.Texture).isTexture) {
                textures.add(val as THREE.Texture);
              }
            }
          }
        }
      }
      for (let i = obj.children.length - 1; i >= 0; i--) {
        stack.push(obj.children[i]);
      }
    }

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

    return { activeObjects, gpuMemoryEstimateBytes: bytes };
  }

  private syncDomDiagnostics(): void {
    const diag = this.perfMonitor.getDiagnostics();
    const canvas = this.renderer.domElement;
    canvas.setAttribute('data-draw-calls', String(diag.drawCalls));
    canvas.setAttribute('data-triangles', String(diag.triangles));
    canvas.setAttribute('data-fps', String(diag.fps));
    canvas.setAttribute('data-dpr', String(diag.pixelRatio));
    canvas.setAttribute('data-bottleneck', diag.bottleneck);
    canvas.setAttribute('data-instanced-proxies', String(diag.instancedProxies));
    canvas.setAttribute('data-batched-proxies', String(diag.batchedProxies));
    canvas.setAttribute('data-active-objects', String(diag.activeObjects));
    canvas.setAttribute('data-world-init-ms', String(diag.worldInitMs));
    canvas.setAttribute('data-asset-prep-ms', String(diag.assetPrepMs));
    canvas.setAttribute(
      'data-gpu-mem-mb',
      String(Math.round((diag.gpuMemoryEstimateBytes / (1024 * 1024)) * 100) / 100),
    );
    canvas.setAttribute('data-scheduler-pending', String(diag.schedulerPendingTasks));
  }

  private performFrame(): void {
    if (this.disposed || this.isTabHidden) {
      this.renderBusy = false;
      return;
    }
    this.renderDirty = false;

    const frameStartMs = performance.now();
    const rawDt = this.lastFrameTimeMs > 0 ? (frameStartMs - this.lastFrameTimeMs) / 1000 : 0.016;
    this.lastFrameTimeMs = frameStartMs;
    const dt = Math.min(0.1, Math.max(0, rawDt));
    this.elapsedSeconds += dt;

    if (this.listenersDirty) {
      this.cachedListeners = Array.from(this.updateListeners.values());
      this.listenersDirty = false;
    }

    const hasUpdates = this.cachedListeners.length > 0;
    if (hasUpdates) {
      for (let i = 0; i < this.cachedListeners.length; i++) {
        const listener = this.cachedListeners[i];
        try {
          listener.fn(dt, this.elapsedSeconds);
        } catch (err) {
          this.updateListeners.delete(listener.id);
          this.listenersDirty = true;
          listener.onError(err);
        }
      }
      if (this.updateListeners.size > 0) {
        this.renderDirty = true;
      }
    }

    const controlsMoved = this.controls.update();
    if (controlsMoved && this.controls.enableDamping) {
      this.renderDirty = true;
    }

    // Shadow map caching:
    // - On static scenes (no active onUpdate loops), skip shadow map re-render during camera orbit/pan/zoom.
    // - On active animated scenes, also skip shadow updates if all shadow-casting lights/meshes are stationary.
    let updateShadowsThisFrame = false;
    if (this.renderer.shadowMap.enabled) {
      if (this.shadowDirty) {
        updateShadowsThisFrame = true;
        this.shadowDirty = false;
        this.scene.updateMatrixWorld();
        this.lastShadowSignature = this.computeShadowCasterSignature();
      } else if (hasUpdates) {
        this.shadowUpdateCounter++;
        const bottleneck = this.perfMonitor.getDiagnostics().bottleneck;
        const shadowCadence = this.isSoftwareGl
          ? 3
          : this.isMobile || bottleneck === 'gpu-bound'
            ? 2
            : 1;
        if (this.shadowUpdateCounter % shadowCadence === 0) {
          this.scene.updateMatrixWorld();
          const sig = this.computeShadowCasterSignature();
          if (sig !== this.lastShadowSignature) {
            updateShadowsThisFrame = true;
            this.lastShadowSignature = sig;
          }
        }
      }
      this.renderer.shadowMap.needsUpdate = updateShadowsThisFrame;
    }

    const finish = () => {
      this.renderBusy = false;
      if (this.renderDirty && !this.disposed && !this.isTabHidden) {
        this.requestRender();
      }
    };

    try {
      // Skip camera-frustum group culling on frames where shadow maps regenerate so offscreen shadow casters stay intact
      this.spatialOptimizer.preRender(
        this.camera,
        true,
        !updateShadowsThisFrame,
        this.viewportHeightPx,
      );
      const renderStartMs = performance.now();

      try {
        this.renderer.render(this.scene, this.camera);
      } finally {
        this.spatialOptimizer.postRender();
      }

      const renderEndMs = performance.now();

      const info = this.renderer.info;
      const shouldScanScene =
        renderEndMs - this.lastSceneScanMs >= 500 ||
        info.render.calls !== this.lastSyncedDrawCalls ||
        info.render.triangles !== this.lastSyncedTriangles;

      if (shouldScanScene) {
        this.lastSceneScanMs = renderEndMs;
        const est = this.estimateSceneResourceStats();
        this.cachedActiveObjects = est.activeObjects;
        this.cachedGpuMemoryBytes = est.gpuMemoryEstimateBytes;
      }

      const spatialStats = this.spatialOptimizer.getStats();
      const intervalMs = this.perfMonitor.recordFrame({
        nowMs: frameStartMs,
        cpuWorkMs: renderStartMs - frameStartMs,
        renderSubmitMs: renderEndMs - renderStartMs,
        drawCalls: info.render.calls,
        triangles: info.render.triangles,
        lines: info.render.lines,
        points: info.render.points,
        geometries: info.memory.geometries,
        textures: info.memory.textures,
        programs: info.programs?.length ?? 0,
        instancedProxies: spatialStats.instancedProxies,
        batchedProxies: spatialStats.batchedProxies,
        batchedSourceMeshes: spatialStats.batchedSourceMeshes,
        culledGroups: spatialStats.culledGroups,
        shadowMapSkipped: this.renderer.shadowMap.enabled && !updateShadowsThisFrame,
        continuous: hasUpdates || Boolean(controlsMoved && this.controls.enableDamping),
        activeObjects: this.cachedActiveObjects,
        gpuMemoryEstimateBytes: this.cachedGpuMemoryBytes,
        schedulerPendingTasks: this.initScheduler.getPendingCount(),
      });

      if (intervalMs !== null && !this.isSoftwareGl) {
        const nextDpr = this.resolutionController.recordFrame(intervalMs);
        if (nextDpr !== null) {
          this.renderer.setPixelRatio(nextDpr);
          this.perfMonitor.setPixelRatio(nextDpr);
        }
      }

      if (
        renderEndMs - this.lastDomAttrSyncMs >= 500 ||
        info.render.calls !== this.lastSyncedDrawCalls ||
        info.render.triangles !== this.lastSyncedTriangles
      ) {
        this.lastDomAttrSyncMs = renderEndMs;
        this.lastSyncedDrawCalls = info.render.calls;
        this.lastSyncedTriangles = info.render.triangles;
        this.syncDomDiagnostics();
      }

      if (this.isSoftwareGl) {
        this.afterDraw(finish);
      } else {
        finish();
      }
    } catch (err) {
      finish();
      throw err;
    }
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (typeof gl.fenceSync === 'function') {
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (this.disposed || this.isTabHidden) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const state = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
        if (state === gl.UNSIGNALED) {
          this.frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          this.frameId = window.setTimeout(cb, 80);
        }
      };
      this.frameId = window.setTimeout(poll, 5);
    } else {
      this.frameId = window.setTimeout(cb, 80);
    }
  }

  handleResize(): void {
    if (this.disposed) return;
    const rect = this.container.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width));
    const height = Math.max(1, Math.floor(rect.height));
    this.viewportHeightPx = height;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    this.requestRender();
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);
    if (this.shaderPrepTimerId !== null) {
      window.clearTimeout(this.shaderPrepTimerId);
      this.shaderPrepTimerId = null;
    }
    this.restoreLoadingManager?.();
    this.restoreLoadingManager = null;
    this.updateListeners.clear();
    this.cachedListeners = [];
    this.resizeObserver.disconnect();
    window.removeEventListener('resize', this.onWindowResize);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
    }
    this.scene.removeEventListener('childadded', this.onSceneChildAdded);
    this.scene.removeEventListener('childremoved', this.onSceneChildRemoved);
    this.clearWorld();
    this.initScheduler.dispose();
    this.spatialOptimizer.dispose();
    if (this.gridHelper) {
      this.scene.remove(this.gridHelper);
      this.gridHelper.geometry.dispose();
      (this.gridHelper.material as THREE.Material).dispose();
      this.gridHelper = null;
    }
    this.controls.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
