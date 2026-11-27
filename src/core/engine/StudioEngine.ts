import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import type { AssetDefinition } from '../../extensions/ExtensionAPI';
import type { ExtensionRegistry } from '../../extensions/ExtensionRegistry';
import { buildFallbackMeshFromSnapshot } from '../../extensions/ProceduralMeshBuilder';
import { solvePlacement, type PlacementSolution } from '../placement/PlacementSystem';
import type { ResourceManager } from '../resources/ResourceManager';
import { evaluateTimeline } from '../timeline/TimelineEngine';
import type {
  DirectorCamera,
  LocalLightSpec,
  Transform,
  Vec3,
  WorldEntity,
} from '../types';
import type { WorldRuntime } from '../world/WorldRuntime';
import { EnvironmentRig } from './EnvironmentRig';

export type GizmoMode = 'translate' | 'rotate' | 'scale';

export interface StudioEngineCallbacks {
  onSelectEntities?: (ids: string[]) => void;
  onEntityTransformCommit?: (id: string, before: Transform, after: Transform) => void;
  onPlaceEntityRequest?: (assetId: string, position: Vec3, rotationY: number) => void;
  onCameraMoved?: (pos: Vec3, target: Vec3) => void;
  onHoverPlacementChange?: (solution: PlacementSolution | null) => void;
  onPlayheadTick?: (time: number) => void;
  onStatsTick?: (stats: { fps: number; drawCalls: number; triangles: number; isSoftwareGl: boolean }) => void;
}

export interface StudioEngineSettings {
  gridVisible: boolean;
  gridSize: number;
  snapEnabled: boolean;
  snapStep: number;
  rotationSnapDeg: number;
  voidPlaneHelperEnabled: boolean;
  helpersVisible: boolean;
}

const _vec3A = new THREE.Vector3();
const _vec3B = new THREE.Vector3();
const _mouseNDC = new THREE.Vector2();
const _voidPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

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

interface EntitySceneNode {
  entityId: string;
  group: THREE.Group;
  lights: THREE.Light[];
  surfaceMeshes: THREE.Mesh[];
  usingFallback: boolean;
}

export class StudioEngine {
  readonly isSoftwareGl: boolean;
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly perspCamera: THREE.PerspectiveCamera;
  readonly orthoCamera: THREE.OrthographicCamera;
  readonly envRig: EnvironmentRig;
  readonly orbitControls: OrbitControls;
  readonly transformControls: TransformControls;

  private container: HTMLElement;
  private world: WorldRuntime;
  private resources: ResourceManager;
  private extensions: ExtensionRegistry;
  private callbacks: StudioEngineCallbacks;

  private activeCamera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  private projectionMode: 'perspective' | 'orthographic' = 'perspective';

  private entityNodes = new Map<string, EntitySceneNode>();
  private cameraHelpers = new Map<string, THREE.Group>();
  private selectedIds = new Set<string>();
  private selectionBoxes: THREE.BoxHelper[] = [];

  private gridHelper: THREE.GridHelper;
  private axesHelper: THREE.AxesHelper;
  private voidPlaneMesh: THREE.Mesh;

  private placementAsset: AssetDefinition | null = null;
  private placementRotationY = 0;
  private ghostGroup: THREE.Group | null = null;
  private ghostValid = true;
  private lastPlacementSolution: PlacementSolution | null = null;

  private gizmoMode: GizmoMode = 'translate';
  private gizmoDragBefore: Transform | null = null;
  private settings: StudioEngineSettings = {
    gridVisible: true,
    gridSize: 120,
    snapEnabled: true,
    snapStep: 1,
    rotationSnapDeg: 15,
    voidPlaneHelperEnabled: false,
    helpersVisible: true,
  };

  private raycaster = new THREE.Raycaster();
  private keysHeld = new Set<string>();

  // Smooth camera damping transition
  private cameraTransition: {
    targetPos: THREE.Vector3;
    targetLook: THREE.Vector3;
  } | null = null;

  // Render pacing & timeline playback
  private frameId = 0;
  private renderBusy = false;
  private renderDirty = false;
  private isPlaying = false;
  private playheadTime = 0;
  private lastTickMs = 0;
  private disposed = false;
  private pointerDownPos = { x: 0, y: 0 };
  private isDraggingGizmo = false;
  private resizeObserver: ResizeObserver;
  private unsubscribes: Array<() => void> = [];
  private lastHoverRaycastMs = 0;
  private lastStatsEmitMs = 0;
  private activeLocalLightBudget = 6;

  constructor(
    container: HTMLElement,
    world: WorldRuntime,
    resources: ResourceManager,
    extensions: ExtensionRegistry,
    callbacks: StudioEngineCallbacks = {},
  ) {
    this.container = container;
    this.world = world;
    this.resources = resources;
    this.extensions = extensions;
    this.callbacks = callbacks;

    this.isSoftwareGl = detectSoftwareGl();

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2),
    );
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const rect = container.getBoundingClientRect();
    const width = Math.max(1, rect.width || window.innerWidth);
    const height = Math.max(1, rect.height || window.innerHeight);
    this.renderer.setSize(width, height);
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.setAttribute('data-testid', 'novera-webgl-canvas');
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();

    this.perspCamera = new THREE.PerspectiveCamera(48, width / height, 0.2, 4000);
    this.perspCamera.position.set(24, 18, 28);

    const aspect = width / height;
    const frustum = 40;
    this.orthoCamera = new THREE.OrthographicCamera(
      (-frustum * aspect) / 2,
      (frustum * aspect) / 2,
      frustum / 2,
      -frustum / 2,
      0.2,
      4000,
    );
    this.orthoCamera.position.copy(this.perspCamera.position);
    this.activeCamera = this.perspCamera;

    this.envRig = new EnvironmentRig(this.scene, this.renderer, this.isSoftwareGl);
    this.envRig.apply(this.world.getEnvironment());

    // Spatial Reference Grid & Origin Axes (purely visual reference helpers, NOT terrain)
    this.gridHelper = new THREE.GridHelper(120, 60, 0x3b4454, 0x1e2430);
    (this.gridHelper.material as THREE.Material).transparent = true;
    (this.gridHelper.material as THREE.Material).opacity = this.world.getEnvironment().skyDomeEnabled
      ? 0.22
      : 0.55;
    this.scene.add(this.gridHelper);

    this.axesHelper = new THREE.AxesHelper(4);
    this.axesHelper.position.set(0, 0.01, 0);
    this.scene.add(this.axesHelper);

    // Optional Void Placement Plane helper (invisible unless user enables Void Plane aid)
    this.voidPlaneMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(400, 400),
      new THREE.MeshBasicMaterial({
        color: 0x3b82f6,
        transparent: true,
        opacity: 0.05,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    this.voidPlaneMesh.rotation.x = -Math.PI / 2;
    this.voidPlaneMesh.visible = false;
    this.scene.add(this.voidPlaneMesh);

    // OrbitControls
    this.orbitControls = new OrbitControls(this.activeCamera, this.renderer.domElement);
    this.orbitControls.enableDamping = !this.isSoftwareGl;
    this.orbitControls.dampingFactor = 0.08;
    this.orbitControls.maxDistance = 1200;
    this.orbitControls.minDistance = 1.5;

    this.orbitControls.addEventListener('start', () => {
      this.cameraTransition = null;
    });
    this.orbitControls.addEventListener('change', () => {
      this.envRig.updateShadowFocus(this.orbitControls.target.x, this.orbitControls.target.z);
      this.updateLocalLightBudget();
      this.callbacks.onCameraMoved?.(
        {
          x: this.activeCamera.position.x,
          y: this.activeCamera.position.y,
          z: this.activeCamera.position.z,
        },
        {
          x: this.orbitControls.target.x,
          y: this.orbitControls.target.y,
          z: this.orbitControls.target.z,
        },
      );
      this.requestRender();
    });

    // TransformControls
    this.transformControls = new TransformControls(this.activeCamera, this.renderer.domElement);
    this.transformControls.setMode(this.gizmoMode);
    this.scene.add(this.transformControls.getHelper());

    this.transformControls.addEventListener('dragging-changed', (event) => {
      const dragging = Boolean(event.value);
      this.isDraggingGizmo = dragging;
      this.orbitControls.enabled = !dragging;

      const attachedObj = this.transformControls.object;
      const entityId = attachedObj?.userData?.entityId as string | undefined;

      if (dragging && entityId) {
        const entity = this.world.getEntity(entityId);
        if (entity) {
          this.gizmoDragBefore = structuredClone(entity.transform);
        }
      } else if (!dragging && entityId && this.gizmoDragBefore) {
        const group = this.entityNodes.get(entityId)?.group;
        if (group) {
          const after: Transform = {
            position: { x: group.position.x, y: group.position.y, z: group.position.z },
            rotation: { x: group.rotation.x, y: group.rotation.y, z: group.rotation.z },
            scale: { x: group.scale.x, y: group.scale.y, z: group.scale.z },
          };
          this.world.updateEntityTransform(entityId, after);
          this.callbacks.onEntityTransformCommit?.(entityId, this.gizmoDragBefore, after);
          this.refreshSelectionBoxes();
        }
        this.gizmoDragBefore = null;
      }
      this.requestRender();
    });

    this.transformControls.addEventListener('objectChange', () => {
      this.refreshSelectionBoxes();
      this.requestRender();
    });

    this.bindEvents();

    // ResizeObserver for clean panel collapse/expand viewport adaptation
    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    // Subscribe to WorldRuntime & ExtensionRegistry events
    this.unsubscribes.push(
      this.world.events.on('entity:added', (ent) => this.syncEntityAdded(ent)),
      this.world.events.on('entity:updated', (ent) => this.syncEntityUpdated(ent)),
      this.world.events.on('entity:removed', ({ id }) => this.syncEntityRemoved(id)),
      this.world.events.on('world:cleared', () => this.clearSceneEntities()),
      this.world.events.on('environment:changed', (cfg) => {
        this.envRig.apply(cfg);
        (this.gridHelper.material as THREE.Material).opacity = cfg.skyDomeEnabled ? 0.22 : 0.55;
        this.requestRender();
      }),
      this.world.events.on('cameras:changed', () => {
        this.rebuildCameraHelpers();
        this.requestRender();
      }),
      this.extensions.events.on('extensions:changed', () => {
        // Reconcile entities whose extension was enabled/disabled without losing project objects!
        this.rebuildAllEntities();
        this.requestRender();
      }),
    );

    // Sync any pre-existing entities
    for (const ent of this.world.getAllEntities()) {
      this.syncEntityAdded(ent);
    }
    this.rebuildCameraHelpers();

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.activeCamera);
    }

    this.requestRender();
  }

  private bindEvents(): void {
    const dom = this.renderer.domElement;

    const onPointerDown = (e: PointerEvent) => {
      this.pointerDownPos = { x: e.clientX, y: e.clientY };
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!this.placementAsset) return;
      const now = performance.now();
      if (now - this.lastHoverRaycastMs < 32) return;
      this.lastHoverRaycastMs = now;
      this.updatePlacementPreview(e);
    };

    const onPointerUp = (e: PointerEvent) => {
      if (this.isDraggingGizmo) return;
      const dist = Math.hypot(
        e.clientX - this.pointerDownPos.x,
        e.clientY - this.pointerDownPos.y,
      );
      if (dist > 5 || e.button !== 0) return;

      if (this.placementAsset) {
        this.updatePlacementPreview(e);
        if (this.lastPlacementSolution && this.lastPlacementSolution.valid) {
          this.callbacks.onPlaceEntityRequest?.(
            this.placementAsset.id,
            this.lastPlacementSolution.position,
            this.placementRotationY,
          );
        }
        return;
      }

      this.pickEntityAtPointer(e);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
      ) {
        return;
      }
      this.keysHeld.add(e.code);

      if (this.placementAsset && (e.key === 'r' || e.key === 'R')) {
        this.placementRotationY += THREE.MathUtils.degToRad(this.settings.rotationSnapDeg || 15);
        if (this.ghostGroup) {
          this.ghostGroup.rotation.y = this.placementRotationY;
          this.requestRender();
        }
      } else if (this.placementAsset && e.key === 'Escape') {
        this.setPlacementAsset(null);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      this.keysHeld.delete(e.code);
    };

    dom.addEventListener('pointerdown', onPointerDown);
    dom.addEventListener('pointermove', onPointerMove);
    dom.addEventListener('pointerup', onPointerUp);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);

    this.unsubscribes.push(() => {
      dom.removeEventListener('pointerdown', onPointerDown);
      dom.removeEventListener('pointermove', onPointerMove);
      dom.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    });
  }

  private getMouseNDC(e: PointerEvent): THREE.Vector2 {
    const rect = this.renderer.domElement.getBoundingClientRect();
    _mouseNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    _mouseNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    return _mouseNDC;
  }

  private pickEntityAtPointer(e: PointerEvent): void {
    const ndc = this.getMouseNDC(e);
    this.raycaster.setFromCamera(ndc, this.activeCamera);

    const pickables: THREE.Object3D[] = [];
    for (const node of this.entityNodes.values()) {
      const ent = this.world.getEntity(node.entityId);
      if (ent && ent.visible && !ent.locked) {
        pickables.push(node.group);
      }
    }

    const hits = this.raycaster.intersectObjects(pickables, true);
    if (hits.length === 0) {
      if (!e.shiftKey) {
        this.setSelectedEntityIds([]);
        this.callbacks.onSelectEntities?.([]);
      }
      return;
    }

    // Walk up parent chain to find root entityId
    let obj: THREE.Object3D | null = hits[0].object;
    let hitEntityId: string | null = null;
    while (obj) {
      if (typeof obj.userData?.entityId === 'string') {
        hitEntityId = obj.userData.entityId;
        break;
      }
      obj = obj.parent;
    }

    if (!hitEntityId) return;

    if (e.shiftKey) {
      const next = new Set(this.selectedIds);
      if (next.has(hitEntityId)) next.delete(hitEntityId);
      else next.add(hitEntityId);
      this.setSelectedEntityIds(Array.from(next));
    } else {
      this.setSelectedEntityIds([hitEntityId]);
    }
    this.callbacks.onSelectEntities?.(Array.from(this.selectedIds));
  }

  private updatePlacementPreview(e: PointerEvent): void {
    if (!this.placementAsset) return;
    const ndc = this.getMouseNDC(e);
    this.raycaster.setFromCamera(ndc, this.activeCamera);

    // Collect surface meshes matching registered surfaces
    const surfaceMeshes: THREE.Mesh[] = [];
    for (const node of this.entityNodes.values()) {
      surfaceMeshes.push(...node.surfaceMeshes);
    }

    let hitPoint: THREE.Vector3 | null = null;
    let surfaceHitY: number | null = null;

    if (surfaceMeshes.length > 0) {
      const hits = this.raycaster.intersectObjects(surfaceMeshes, false);
      if (hits.length > 0) {
        hitPoint = hits[0].point;
        surfaceHitY = hits[0].point.y;
      }
    }

    if (!hitPoint && this.settings.voidPlaneHelperEnabled) {
      const planeHit = new THREE.Vector3();
      if (this.raycaster.ray.intersectPlane(_voidPlane, planeHit)) {
        hitPoint = planeHit;
      }
    }

    // Also allow terrain/surface assets themselves to be placed on Y=0 even if no terrain exists yet!
    const isSurfaceAsset =
      Boolean(this.placementAsset.surfaceCapabilities?.length) &&
      (this.placementAsset.surfaceCapabilities!.includes('terrain') ||
        this.placementAsset.surfaceCapabilities!.includes('road') ||
        this.placementAsset.surfaceCapabilities!.includes('placeable'));

    if (!hitPoint && isSurfaceAsset) {
      const planeHit = new THREE.Vector3();
      if (this.raycaster.ray.intersectPlane(_voidPlane, planeHit)) {
        hitPoint = planeHit;
      }
    }

    if (!hitPoint) {
      if (this.ghostGroup) this.ghostGroup.visible = false;
      this.lastPlacementSolution = null;
      this.callbacks.onHoverPlacementChange?.(null);
      this.requestRender();
      return;
    }

    const solution = solvePlacement(this.world, {
      worldX: hitPoint.x,
      worldZ: hitPoint.z,
      surfaceHitY,
      footprint: this.placementAsset.footprint,
      scale: { x: 1, y: 1, z: 1 },
      pivot: this.placementAsset.pivot,
      snapEnabled: this.settings.snapEnabled,
      snapStep: this.settings.snapStep,
      allowVoidPlane: this.settings.voidPlaneHelperEnabled || isSurfaceAsset,
      requiredSurfaceCapability: this.placementAsset.requiredPlacementSurface ?? 'placeable',
      checkCollisions: !isSurfaceAsset,
    });

    this.lastPlacementSolution = solution;
    this.callbacks.onHoverPlacementChange?.(solution);

    if (this.ghostGroup) {
      this.ghostGroup.visible = true;
      this.ghostGroup.position.set(solution.position.x, solution.position.y, solution.position.z);
      this.ghostGroup.rotation.y = this.placementRotationY;
      if (this.ghostValid !== solution.valid) {
        this.ghostValid = solution.valid;
        this.tintGhostGroup(this.ghostGroup, solution.valid);
      }
    }
    this.requestRender();
  }

  private tintGhostGroup(group: THREE.Group, valid: boolean): void {
    const color = valid ? 0x3b82f6 : 0xef4444;
    group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.material = new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.42,
          wireframe: false,
          depthWrite: false,
        });
      }
    });
  }

  setPlacementAsset(asset: AssetDefinition | null): void {
    if (this.ghostGroup) {
      this.scene.remove(this.ghostGroup);
      this.resources.disposeObject3D(this.ghostGroup);
      this.ghostGroup = null;
    }

    this.placementAsset = asset;
    this.placementRotationY = 0;
    this.lastPlacementSolution = null;
    this.callbacks.onHoverPlacementChange?.(null);

    if (asset) {
      const dummyEntity: WorldEntity = {
        id: '__ghost__',
        name: asset.name,
        assetId: asset.id,
        extensionId: asset.extensionId,
        extensionVersion: '1.0.0',
        category: asset.category,
        transform: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0 },
          scale: { x: 1, y: 1, z: 1 },
        },
        pivot: asset.pivot,
        footprint: asset.footprint,
        properties: { ...asset.defaultProperties },
        visible: true,
        locked: false,
        createdAt: 0,
        updatedAt: 0,
      };
      const meshObj = asset.buildMesh({
        entity: dummyEntity,
        acquireGeometry: (k, f) => this.resources.acquireGeometry(k, 'ghost', f),
        acquireMaterial: (k, f) => this.resources.acquireMaterial(k, 'ghost', f),
        acquireTexture: (k, f) => this.resources.acquireTexture(k, 'ghost', f),
      });
      const wrapper = new THREE.Group();
      wrapper.add(meshObj);
      this.ghostValid = true;
      this.tintGhostGroup(wrapper, true);
      wrapper.visible = false;
      this.scene.add(wrapper);
      this.ghostGroup = wrapper;
    }

    this.requestRender();
  }

  // --- Scene Entity Synchronization ---

  private buildEntityNode(entity: WorldEntity): EntitySceneNode {
    const asset = this.extensions.getAsset(entity.assetId);
    const ownerId = asset ? `ext:${asset.extensionId}` : `fallback:${entity.id}`;

    let visual: THREE.Object3D;
    let usingFallback = false;

    if (asset) {
      visual = asset.buildMesh({
        entity,
        acquireGeometry: (k, f) => this.resources.acquireGeometry(k, ownerId, f),
        acquireMaterial: (k, f) => this.resources.acquireMaterial(k, ownerId, f),
        acquireTexture: (k, f) => this.resources.acquireTexture(k, ownerId, f),
      });

      // Register surface if this asset provides one
      if (asset.createSurface) {
        const surfaceDef = asset.createSurface(entity);
        if (surfaceDef) {
          this.world.registerSurface({
            ...surfaceDef,
            extensionId: asset.extensionId,
          });
        }
      }
    } else {
      usingFallback = true;
      visual = buildFallbackMeshFromSnapshot(
        entity.snapshot,
        (k, f) => this.resources.acquireGeometry(k, ownerId, f),
        (k, f) => this.resources.acquireMaterial(k, ownerId, f),
        entity.materialOverride,
      );
    }

    const group = new THREE.Group();
    group.userData.entityId = entity.id;
    group.name = entity.name;
    group.visible = entity.visible;
    group.position.set(entity.transform.position.x, entity.transform.position.y, entity.transform.position.z);
    group.rotation.set(entity.transform.rotation.x, entity.transform.rotation.y, entity.transform.rotation.z);
    group.scale.set(entity.transform.scale.x, entity.transform.scale.y, entity.transform.scale.z);
    group.add(visual);

    const surfaceMeshes: THREE.Mesh[] = [];
    if (entity.surfaceCapabilities && entity.surfaceCapabilities.length > 0) {
      visual.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          surfaceMeshes.push(child);
        }
      });
    }

    // Genuine Local Lights attached to instance
    const lights: THREE.Light[] = [];
    if (entity.localLights) {
      for (const spec of entity.localLights) {
        const light = this.createThreeLocalLight(spec);
        group.add(light);
        lights.push(light);
      }
    }

    return { entityId: entity.id, group, lights, surfaceMeshes, usingFallback };
  }

  private createThreeLocalLight(spec: LocalLightSpec): THREE.Light {
    if (spec.type === 'spot') {
      const spot = new THREE.SpotLight(
        spec.color,
        spec.enabled ? spec.intensity : 0,
        spec.distance,
        spec.angle ?? Math.PI / 5,
        spec.penumbra ?? 0.4,
        spec.decay,
      );
      spot.position.set(spec.offset.x, spec.offset.y, spec.offset.z);
      spot.target.position.set(spec.offset.x, 0, spec.offset.z);
      spot.add(spot.target);
      spot.userData.lightSpec = spec;
      return spot;
    }
    const point = new THREE.PointLight(
      spec.color,
      spec.enabled ? spec.intensity : 0,
      spec.distance,
      spec.decay,
    );
    point.position.set(spec.offset.x, spec.offset.y, spec.offset.z);
    point.userData.lightSpec = spec;
    return point;
  }

  private syncEntityAdded(entity: WorldEntity): void {
    if (this.entityNodes.has(entity.id)) {
      this.syncEntityRemoved(entity.id);
    }
    const node = this.buildEntityNode(entity);
    this.scene.add(node.group);
    this.entityNodes.set(entity.id, node);
    this.updateLocalLightBudget();
    this.requestRender();
  }

  private syncEntityUpdated(entity: WorldEntity): void {
    const existing = this.entityNodes.get(entity.id);
    if (!existing) {
      this.syncEntityAdded(entity);
      return;
    }
    // Rebuild visuals cleanly if properties/materials/lights changed
    this.syncEntityRemoved(entity.id);
    const rebuilt = this.buildEntityNode(entity);
    this.scene.add(rebuilt.group);
    this.entityNodes.set(entity.id, rebuilt);

    if (this.selectedIds.has(entity.id)) {
      this.attachGizmoToSelection();
      this.refreshSelectionBoxes();
    }
    this.updateLocalLightBudget();
    this.requestRender();
  }

  private syncEntityRemoved(id: string): void {
    const node = this.entityNodes.get(id);
    if (!node) return;
    if (this.transformControls.object === node.group) {
      this.transformControls.detach();
    }
    this.scene.remove(node.group);
    this.resources.disposeObject3D(node.group);
    this.entityNodes.delete(id);
    if (this.selectedIds.delete(id)) {
      this.refreshSelectionBoxes();
    }
    this.requestRender();
  }

  private clearSceneEntities(): void {
    this.transformControls.detach();
    for (const node of this.entityNodes.values()) {
      this.scene.remove(node.group);
      this.resources.disposeObject3D(node.group);
    }
    this.entityNodes.clear();
    this.selectedIds.clear();
    this.refreshSelectionBoxes();
    this.rebuildCameraHelpers();
    this.requestRender();
  }

  private rebuildAllEntities(): void {
    for (const ent of this.world.getAllEntities()) {
      this.syncEntityUpdated(ent);
    }
  }

  /**
   * Enforces local PointLight/SpotLight active budget sorted by proximity to camera
   * so large cities with dozens of street lamps stay fast on GPU & software WebGL.
   */
  private updateLocalLightBudget(): void {
    const candidates: Array<{ light: THREE.Light; distSq: number; spec: LocalLightSpec }> = [];
    for (const node of this.entityNodes.values()) {
      for (const light of node.lights) {
        const spec = light.userData.lightSpec as LocalLightSpec | undefined;
        if (!spec || !spec.enabled) {
          light.intensity = 0;
          continue;
        }
        light.getWorldPosition(_vec3A);
        const distSq = _vec3A.distanceToSquared(this.activeCamera.position);
        candidates.push({ light, distSq, spec });
      }
    }
    candidates.sort((a, b) => a.distSq - b.distSq);
    const maxLights = this.isSoftwareGl ? 3 : this.activeLocalLightBudget;
    candidates.forEach((item, idx) => {
      item.light.intensity = idx < maxLights ? item.spec.intensity : 0;
    });
  }

  // --- Selection & Gizmo ---

  setSelectedEntityIds(ids: string[]): void {
    this.selectedIds = new Set(ids.filter((id) => this.entityNodes.has(id)));
    this.attachGizmoToSelection();
    this.refreshSelectionBoxes();
    this.requestRender();
  }

  private attachGizmoToSelection(): void {
    if (this.selectedIds.size === 1) {
      const onlyId = Array.from(this.selectedIds)[0];
      const node = this.entityNodes.get(onlyId);
      const ent = this.world.getEntity(onlyId);
      if (node && ent && !ent.locked) {
        this.transformControls.attach(node.group);
        return;
      }
    }
    this.transformControls.detach();
  }

  private refreshSelectionBoxes(): void {
    for (const box of this.selectionBoxes) {
      this.scene.remove(box);
      box.dispose();
    }
    this.selectionBoxes = [];
    for (const id of this.selectedIds) {
      const node = this.entityNodes.get(id);
      if (!node) continue;
      const helper = new THREE.BoxHelper(node.group, 0x3b82f6);
      this.scene.add(helper);
      this.selectionBoxes.push(helper);
    }
  }

  setGizmoMode(mode: GizmoMode): void {
    this.gizmoMode = mode;
    this.transformControls.setMode(mode);
    this.applySnapToGizmo();
    this.requestRender();
  }

  private applySnapToGizmo(): void {
    if (this.settings.snapEnabled) {
      this.transformControls.setTranslationSnap(this.settings.snapStep);
      this.transformControls.setRotationSnap(
        THREE.MathUtils.degToRad(this.settings.rotationSnapDeg),
      );
      this.transformControls.setScaleSnap(0.1);
    } else {
      this.transformControls.setTranslationSnap(null);
      this.transformControls.setRotationSnap(null);
      this.transformControls.setScaleSnap(null);
    }
  }

  // --- Camera Controls & Director Cameras ---

  setProjectionMode(mode: 'perspective' | 'orthographic'): void {
    if (this.projectionMode === mode) return;
    this.projectionMode = mode;
    const prevPos = this.activeCamera.position.clone();
    const target = this.orbitControls.target.clone();

    if (mode === 'orthographic') {
      const dist = prevPos.distanceTo(target);
      const rect = this.container.getBoundingClientRect();
      const aspect = Math.max(0.1, rect.width / Math.max(1, rect.height));
      const frustum = Math.max(10, dist * 0.9);
      this.orthoCamera.left = (-frustum * aspect) / 2;
      this.orthoCamera.right = (frustum * aspect) / 2;
      this.orthoCamera.top = frustum / 2;
      this.orthoCamera.bottom = -frustum / 2;
      this.orthoCamera.position.copy(prevPos);
      this.orthoCamera.lookAt(target);
      this.orthoCamera.updateProjectionMatrix();
      this.activeCamera = this.orthoCamera;
    } else {
      this.perspCamera.position.copy(prevPos);
      this.perspCamera.lookAt(target);
      this.perspCamera.updateProjectionMatrix();
      this.activeCamera = this.perspCamera;
    }

    this.orbitControls.object = this.activeCamera;
    this.transformControls.camera = this.activeCamera;
    this.orbitControls.update();
    this.requestRender();
  }

  setCameraView(position: Vec3, target: Vec3, instant = false): void {
    if (instant || this.isSoftwareGl) {
      this.activeCamera.position.set(position.x, position.y, position.z);
      this.orbitControls.target.set(target.x, target.y, target.z);
      this.orbitControls.update();
      this.cameraTransition = null;
      this.requestRender();
      return;
    }
    this.cameraTransition = {
      targetPos: new THREE.Vector3(position.x, position.y, position.z),
      targetLook: new THREE.Vector3(target.x, target.y, target.z),
    };
    this.requestRender();
  }

  focusSelected(): void {
    if (this.selectedIds.size === 0) {
      this.setCameraView({ x: 24, y: 18, z: 28 }, { x: 0, y: 0, z: 0 });
      return;
    }
    const firstId = Array.from(this.selectedIds)[0];
    const node = this.entityNodes.get(firstId);
    if (!node) return;
    const box = new THREE.Box3().setFromObject(node.group);
    const center = box.getCenter(_vec3A);
    const size = box.getSize(_vec3B);
    const maxDim = Math.max(size.x, size.y, size.z, 4);
    this.setCameraView(
      {
        x: center.x + maxDim * 1.4,
        y: center.y + maxDim * 1.05,
        z: center.z + maxDim * 1.4,
      },
      { x: center.x, y: center.y, z: center.z },
    );
  }

  lookThroughDirectorCamera(cam: DirectorCamera): void {
    this.perspCamera.fov = cam.fov;
    this.perspCamera.updateProjectionMatrix();
    if (this.projectionMode !== 'perspective') {
      this.setProjectionMode('perspective');
    }
    this.setCameraView(cam.position, cam.target, true);
  }

  getCurrentCameraPose(): { position: Vec3; target: Vec3; fov: number } {
    return {
      position: {
        x: Math.round(this.activeCamera.position.x * 100) / 100,
        y: Math.round(this.activeCamera.position.y * 100) / 100,
        z: Math.round(this.activeCamera.position.z * 100) / 100,
      },
      target: {
        x: Math.round(this.orbitControls.target.x * 100) / 100,
        y: Math.round(this.orbitControls.target.y * 100) / 100,
        z: Math.round(this.orbitControls.target.z * 100) / 100,
      },
      fov: this.perspCamera.fov,
    };
  }

  private rebuildCameraHelpers(): void {
    for (const h of this.cameraHelpers.values()) {
      this.scene.remove(h);
      this.resources.disposeObject3D(h);
    }
    this.cameraHelpers.clear();

    if (!this.settings.helpersVisible) return;

    const cams = this.world.getDirectorCameras();
    const activeId = this.world.getActiveDirectorCameraId();
    for (const cam of cams) {
      if (cam.id === activeId) continue; // Don't render helper right in front of own lens
      const g = new THREE.Group();
      const bodyGeo = new THREE.BoxGeometry(0.9, 0.65, 1.3);
      const bodyMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b, wireframe: true });
      const body = new THREE.Mesh(bodyGeo, bodyMat);
      g.add(body);
      g.position.set(cam.position.x, cam.position.y, cam.position.z);
      g.lookAt(cam.target.x, cam.target.y, cam.target.z);
      this.scene.add(g);
      this.cameraHelpers.set(cam.id, g);
    }
  }

  // --- Settings ---

  updateSettings(patch: Partial<StudioEngineSettings>): void {
    this.settings = { ...this.settings, ...patch };
    this.gridHelper.visible = this.settings.gridVisible;
    this.axesHelper.visible = this.settings.helpersVisible;
    this.voidPlaneMesh.visible = this.settings.voidPlaneHelperEnabled;
    this.applySnapToGizmo();
    this.rebuildCameraHelpers();
    this.requestRender();
  }

  getSettings(): StudioEngineSettings {
    return { ...this.settings };
  }

  // --- Timeline Playback & Deterministic Frame Evaluation ---

  setTimelinePlayback(playing: boolean, time?: number): void {
    this.isPlaying = playing;
    if (typeof time === 'number') {
      this.playheadTime = time;
      this.applyTimelineAtTime(time);
    }
    this.lastTickMs = performance.now();
    this.requestRender();
  }

  applyTimelineAtTime(time: number): void {
    const tl = this.world.getTimeline();
    const evaluated = evaluateTimeline(tl, time);

    for (const [entityId, props] of evaluated.entities.entries()) {
      const node = this.entityNodes.get(entityId);
      const entity = this.world.getEntity(entityId);
      if (!node || !entity) continue;

      if (props['position.x'] !== undefined) node.group.position.x = props['position.x'];
      if (props['position.y'] !== undefined) node.group.position.y = props['position.y'];
      if (props['position.z'] !== undefined) node.group.position.z = props['position.z'];
      if (props['rotation.x'] !== undefined) node.group.rotation.x = props['rotation.x'];
      if (props['rotation.y'] !== undefined) node.group.rotation.y = props['rotation.y'];
      if (props['rotation.z'] !== undefined) node.group.rotation.z = props['rotation.z'];
      if (props['scale.x'] !== undefined) node.group.scale.x = props['scale.x'];
      if (props['scale.y'] !== undefined) node.group.scale.y = props['scale.y'];
      if (props['scale.z'] !== undefined) node.group.scale.z = props['scale.z'];
    }

    const activeCamId = this.world.getActiveDirectorCameraId();
    if (activeCamId && evaluated.cameras.has(activeCamId)) {
      const camBase = this.world.getDirectorCameras().find((c) => c.id === activeCamId);
      const cProps = evaluated.cameras.get(activeCamId)!;
      if (camBase) {
        this.perspCamera.position.set(
          cProps['position.x'] ?? camBase.position.x,
          cProps['position.y'] ?? camBase.position.y,
          cProps['position.z'] ?? camBase.position.z,
        );
        if (cProps.fov !== undefined) {
          this.perspCamera.fov = cProps.fov;
          this.perspCamera.updateProjectionMatrix();
        }
        this.orbitControls.target.set(camBase.target.x, camBase.target.y, camBase.target.z);
        this.orbitControls.update();
      }
    }

    if (evaluated.environment.sunElevation !== undefined) {
      const env = this.world.getEnvironment();
      this.envRig.apply({ ...env, sunElevation: evaluated.environment.sunElevation });
    }

    this.refreshSelectionBoxes();
    this.requestRender();
  }

  /**
   * Deterministic off-screen-sized render for the Export pipeline.
   * Restores viewport state immediately after capturing the frame blob.
   */
  async renderDeterministicFrame(params: {
    time: number;
    width: number;
    height: number;
    camera: DirectorCamera | null;
    shadows: boolean;
  }): Promise<HTMLCanvasElement> {
    this.applyTimelineAtTime(params.time);

    const prevGrid = this.gridHelper.visible;
    const prevAxes = this.axesHelper.visible;
    const prevVoid = this.voidPlaneMesh.visible;
    const prevGizmo = this.transformControls.getHelper().visible;
    const prevBoxes = this.selectionBoxes.map((b) => b.visible);

    // Hide editor helpers for clean cinematic output
    this.gridHelper.visible = false;
    this.axesHelper.visible = false;
    this.voidPlaneMesh.visible = false;
    this.transformControls.getHelper().visible = false;
    this.selectionBoxes.forEach((b) => (b.visible = false));
    this.cameraHelpers.forEach((h) => (h.visible = false));

    const exportCam = new THREE.PerspectiveCamera(
      params.camera?.fov ?? this.perspCamera.fov,
      params.width / params.height,
      0.2,
      4000,
    );
    if (params.camera) {
      const evaluated = evaluateTimeline(this.world.getTimeline(), params.time);
      const camTrack = evaluated.cameras.get(params.camera.id);
      exportCam.position.set(
        camTrack?.['position.x'] ?? params.camera.position.x,
        camTrack?.['position.y'] ?? params.camera.position.y,
        camTrack?.['position.z'] ?? params.camera.position.z,
      );
      if (camTrack?.fov !== undefined) {
        exportCam.fov = camTrack.fov;
        exportCam.updateProjectionMatrix();
      }
      exportCam.lookAt(
        params.camera.target.x,
        params.camera.target.y,
        params.camera.target.z,
      );
    } else {
      exportCam.position.copy(this.activeCamera.position);
      exportCam.quaternion.copy(this.activeCamera.quaternion);
    }

    const prevSize = new THREE.Vector2();
    this.renderer.getSize(prevSize);
    const prevPixelRatio = this.renderer.getPixelRatio();
    const prevShadows = this.renderer.shadowMap.enabled;

    this.renderer.setPixelRatio(1);
    this.renderer.setSize(params.width, params.height, false);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl && params.shadows;

    this.renderer.render(this.scene, exportCam);

    // Copy rendered WebGL buffer into a dedicated 2D canvas of exact output resolution
    const outCanvas = document.createElement('canvas');
    outCanvas.width = params.width;
    outCanvas.height = params.height;
    const ctx2d = outCanvas.getContext('2d');
    if (ctx2d) {
      ctx2d.drawImage(this.renderer.domElement, 0, 0, params.width, params.height);
    }

    // Restore interactive viewport state
    this.renderer.setPixelRatio(prevPixelRatio);
    this.renderer.setSize(prevSize.x, prevSize.y, false);
    this.renderer.shadowMap.enabled = prevShadows;
    this.gridHelper.visible = prevGrid;
    this.axesHelper.visible = prevAxes;
    this.voidPlaneMesh.visible = prevVoid;
    this.transformControls.getHelper().visible = prevGizmo;
    this.selectionBoxes.forEach((b, i) => (b.visible = prevBoxes[i]));
    this.cameraHelpers.forEach((h) => (h.visible = this.settings.helpersVisible));

    this.requestRender();
    return outCanvas;
  }

  // --- Coalesced On-Demand & Paced Render Loop ---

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

    const now = performance.now();
    const dt = this.lastTickMs > 0 ? Math.min(0.1, (now - this.lastTickMs) / 1000) : 0.016;
    this.lastTickMs = now;

    // Keyboard WASD/QE free-camera pan
    if (this.keysHeld.size > 0 && !this.placementAsset) {
      const moveSpeed = 24 * dt;
      const forward = new THREE.Vector3();
      this.activeCamera.getWorldDirection(forward);
      forward.y = 0;
      if (forward.lengthSq() > 0.0001) forward.normalize();
      const right = new THREE.Vector3().crossVectors(forward, THREE.Object3D.DEFAULT_UP).normalize();

      const delta = new THREE.Vector3();
      if (this.keysHeld.has('KeyW') || this.keysHeld.has('ArrowUp')) delta.addScaledVector(forward, moveSpeed);
      if (this.keysHeld.has('KeyS') || this.keysHeld.has('ArrowDown')) delta.addScaledVector(forward, -moveSpeed);
      if (this.keysHeld.has('KeyA') || this.keysHeld.has('ArrowLeft')) delta.addScaledVector(right, -moveSpeed);
      if (this.keysHeld.has('KeyD') || this.keysHeld.has('ArrowRight')) delta.addScaledVector(right, moveSpeed);
      if (this.keysHeld.has('KeyE')) delta.y += moveSpeed;
      if (this.keysHeld.has('KeyQ')) delta.y -= moveSpeed;

      if (delta.lengthSq() > 0) {
        this.activeCamera.position.add(delta);
        this.orbitControls.target.add(delta);
        this.renderDirty = true;
      }
    }

    // Smooth camera transition damping
    if (this.cameraTransition) {
      const lambda = 10;
      const pos = this.activeCamera.position;
      const tgt = this.orbitControls.target;
      pos.x = THREE.MathUtils.damp(pos.x, this.cameraTransition.targetPos.x, lambda, dt);
      pos.y = THREE.MathUtils.damp(pos.y, this.cameraTransition.targetPos.y, lambda, dt);
      pos.z = THREE.MathUtils.damp(pos.z, this.cameraTransition.targetPos.z, lambda, dt);
      tgt.x = THREE.MathUtils.damp(tgt.x, this.cameraTransition.targetLook.x, lambda, dt);
      tgt.y = THREE.MathUtils.damp(tgt.y, this.cameraTransition.targetLook.y, lambda, dt);
      tgt.z = THREE.MathUtils.damp(tgt.z, this.cameraTransition.targetLook.z, lambda, dt);

      const remaining =
        pos.distanceTo(this.cameraTransition.targetPos) +
        tgt.distanceTo(this.cameraTransition.targetLook);
      if (remaining < 0.05) {
        this.cameraTransition = null;
      } else {
        this.renderDirty = true;
      }
    }

    // Timeline playback advancement
    if (this.isPlaying) {
      const tl = this.world.getTimeline();
      this.playheadTime += dt;
      if (this.playheadTime > tl.duration) {
        this.playheadTime = 0;
      }
      this.applyTimelineAtTime(this.playheadTime);
      this.callbacks.onPlayheadTick?.(this.playheadTime);
      this.renderDirty = true;
    }

    this.orbitControls.update();
    this.renderer.render(this.scene, this.activeCamera);

    if (now - this.lastStatsEmitMs > 400) {
      this.lastStatsEmitMs = now;
      this.callbacks.onStatsTick?.({
        fps: dt > 0 ? Math.round(1 / dt) : 60,
        drawCalls: this.renderer.info.render.calls,
        triangles: this.renderer.info.render.triangles,
        isSoftwareGl: this.isSoftwareGl,
      });
    }

    const done = () => {
      this.renderBusy = false;
      if (this.renderDirty && !this.disposed) {
        this.requestRender();
      }
    };

    if (this.isSoftwareGl) {
      this.afterDraw(done);
    } else {
      done();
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
    const aspect = width / height;

    this.perspCamera.aspect = aspect;
    this.perspCamera.updateProjectionMatrix();

    const frustum = (this.orthoCamera.top - this.orthoCamera.bottom) || 40;
    this.orthoCamera.left = (-frustum * aspect) / 2;
    this.orthoCamera.right = (frustum * aspect) / 2;
    this.orthoCamera.updateProjectionMatrix();

    this.renderer.setSize(width, height);
    this.requestRender();
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);
    this.resizeObserver.disconnect();
    this.unsubscribes.forEach((u) => u());
    this.clearSceneEntities();
    this.setPlacementAsset(null);
    this.envRig.dispose();
    this.orbitControls.dispose();
    this.transformControls.dispose();
    this.gridHelper.geometry.dispose();
    (this.gridHelper.material as THREE.Material).dispose();
    this.axesHelper.geometry.dispose();
    (this.axesHelper.material as THREE.Material).dispose();
    this.voidPlaneMesh.geometry.dispose();
    (this.voidPlaneMesh.material as THREE.Material).dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
