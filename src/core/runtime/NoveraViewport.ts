import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { AppSettings, SerializedFog, SerializedSceneObject, Vec3 } from '../types';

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

export function disposeObject3DResources(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const anyObj = obj as THREE.Object3D & {
      geometry?: THREE.BufferGeometry;
      material?: THREE.Material | THREE.Material[];
    };
    if (anyObj.geometry) {
      anyObj.geometry.dispose();
    }
    if (anyObj.material) {
      const mats = Array.isArray(anyObj.material) ? anyObj.material : [anyObj.material];
      for (const m of mats) {
        const record = m as unknown as Record<string, unknown>;
        for (const val of Object.values(record)) {
          if (val && typeof val === 'object' && 'isTexture' in val && (val as THREE.Texture).isTexture) {
            (val as THREE.Texture).dispose();
          }
        }
        m.dispose();
      }
    }
  });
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
 * - Never intercepts or alters extension Three.js logic.
 * - Provides viewing-only camera OrbitControls (touch & mouse), resize handling,
 *   continuous update loop when extensions subscribe via `onUpdate`, and on-demand rendering otherwise.
 */
export class NoveraViewport {
  readonly isSoftwareGl: boolean;
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;

  private container: HTMLElement;
  private resizeObserver: ResizeObserver;
  private gridHelper: THREE.GridHelper | null = null;
  private settings: AppSettings = { showReferenceGrid: false };

  private updateListeners = new Map<string, UpdateListener>();
  private lastFrameTimeMs = 0;
  private elapsedSeconds = 0;

  private frameId = 0;
  private renderBusy = false;
  private renderDirty = false;
  private disposed = false;

  private activeTaggingExtensionId: string | null = null;
  private onSceneChildAdded: (event: { child: THREE.Object3D }) => void;
  private onWindowResize: () => void;

  constructor(container: HTMLElement, initialSettings: AppSettings = { showReferenceGrid: false }) {
    this.container = container;
    this.settings = { ...initialSettings };
    this.isSoftwareGl = detectSoftwareGl();

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2),
    );
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const rect = container.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width || window.innerWidth));
    const height = Math.max(1, Math.floor(rect.height || window.innerHeight));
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

    // Tag newly added direct children strictly for save/restore deduplication when an extension is activating
    this.onSceneChildAdded = (event) => {
      if (this.activeTaggingExtensionId && !event.child.userData?.__noveraCoreHelper) {
        event.child.userData.__noveraExtensionId = this.activeTaggingExtensionId;
      }
    };
    this.scene.addEventListener('childadded', this.onSceneChildAdded);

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

    this.applySettings(this.settings);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);
    this.onWindowResize = () => this.handleResize();
    window.addEventListener('resize', this.onWindowResize);

    this.requestRender();
  }

  setActiveTaggingExtension(extId: string | null): void {
    this.activeTaggingExtensionId = extId;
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
    if (wasEmpty) {
      this.lastFrameTimeMs = performance.now();
      this.requestRender();
    }
    return () => {
      this.updateListeners.delete(id);
    };
  }

  removeUpdatesForExtension(extensionId: string): void {
    for (const [id, entry] of Array.from(this.updateListeners.entries())) {
      if (entry.extensionId === extensionId) {
        this.updateListeners.delete(id);
      }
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
    this.scene.background = new THREE.Color(DEFAULT_VOID_BG);
    this.requestRender();
  }

  exportWorldState(): {
    sceneBackground: string | null;
    sceneFog: SerializedFog | null;
    sceneObjects: SerializedSceneObject[];
  } {
    const sceneObjects: SerializedSceneObject[] = [];
    for (const child of this.scene.children) {
      if (child.userData?.__noveraCoreHelper) continue;
      try {
        sceneObjects.push({
          uuid: child.uuid,
          ownerExtensionId:
            typeof child.userData?.__noveraExtensionId === 'string'
              ? child.userData.__noveraExtensionId
              : undefined,
          json: child.toJSON() as unknown as Record<string, unknown>,
        });
      } catch {
        // Skip objects with custom non-serializable shader/external references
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

    this.requestRender();
  }

  requestRender(): void {
    if (this.disposed) return;
    if (this.renderBusy) {
      this.renderDirty = true;
      return;
    }
    this.renderBusy = true;
    this.frameId = requestAnimationFrame(() => this.performFrame());
  }

  private performFrame(): void {
    if (this.disposed) return;
    this.renderDirty = false;

    const nowMs = performance.now();
    const rawDt = this.lastFrameTimeMs > 0 ? (nowMs - this.lastFrameTimeMs) / 1000 : 0.016;
    this.lastFrameTimeMs = nowMs;
    const dt = Math.min(0.1, Math.max(0, rawDt));
    this.elapsedSeconds += dt;

    if (this.updateListeners.size > 0) {
      for (const listener of Array.from(this.updateListeners.values())) {
        try {
          listener.fn(dt, this.elapsedSeconds);
        } catch (err) {
          this.updateListeners.delete(listener.id);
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

    this.renderer.render(this.scene, this.camera);

    const finish = () => {
      this.renderBusy = false;
      if (this.renderDirty && !this.disposed) {
        this.requestRender();
      }
    };

    if (this.isSoftwareGl) {
      this.afterDraw(finish);
    } else {
      finish();
    }
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (typeof gl.fenceSync === 'function') {
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (this.disposed) {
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
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    this.requestRender();
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);
    this.updateListeners.clear();
    this.resizeObserver.disconnect();
    window.removeEventListener('resize', this.onWindowResize);
    this.scene.removeEventListener('childadded', this.onSceneChildAdded);
    this.clearWorld();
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
