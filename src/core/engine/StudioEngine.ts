import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { AssetDefinition } from '../../extensions/ExtensionAPI';
import type { ExtensionRegistry } from '../../extensions/ExtensionRegistry';
import { buildFallbackMeshFromSnapshot } from '../../extensions/ProceduralMeshBuilder';
import { solvePlacement, type PlacementSolution } from '../placement/PlacementSystem';
import type { ResourceManager } from '../resources/ResourceManager';
import type { LocalLightSpec, Vec3, WorldEntity } from '../types';
import type { WorldRuntime } from '../world/WorldRuntime';
import { EnvironmentRig } from './EnvironmentRig';

export interface StudioEngineCallbacks {
  onSelectEntity?: (id: string | null) => void;
  onPlaceEntityRequest?: (assetId: string, position: Vec3, rotationY: number) => void;
  onHoverPlacementChange?: (solution: PlacementSolution | null) => void;
  onStatsTick?: (stats: { drawCalls: number; triangles: number; isSoftwareGl: boolean }) => void;
}

export interface StudioEngineSettings {
  gridVisible: boolean;
  gridSize: number;
  snapEnabled: boolean;
  snapStep: number;
  voidPlaneHelperEnabled: boolean;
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
  readonly camera: THREE.PerspectiveCamera;
  readonly envRig: EnvironmentRig;
  readonly orbitControls: OrbitControls;

  private container: HTMLElement;
  private world: WorldRuntime;
  private resources: ResourceManager;
  private extensions: ExtensionRegistry;
  private callbacks: StudioEngineCallbacks;

  private entityNodes = new Map<string, EntitySceneNode>();
  private selectedId: string | null = null;
  private selectionBox: THREE.BoxHelper | null = null;

  private gridHelper: THREE.GridHelper;
  private axesHelper: THREE.AxesHelper;
  private voidPlaneMesh: THREE.Mesh;

  private placementAsset: AssetDefinition | null = null;
  private placementRotationY = 0;
  private ghostGroup: THREE.Group | null = null;
  private ghostValid = true;
  private lastPlacementSolution: PlacementSolution | null = null;

  private settings: StudioEngineSettings = {
    gridVisible: true,
    gridSize: 120,
    snapEnabled: true,
    snapStep: 1,
    voidPlaneHelperEnabled: false,
  };

  private raycaster = new THREE.Raycaster();
  private keysHeld = new Set<string>();
  private cameraTransition: { targetPos: THREE.Vector3; targetLook: THREE.Vector3 } | null = null;

  private frameId = 0;
  private renderBusy = false;
  private renderDirty = false;
  private lastTickMs = 0;
  private disposed = false;
  private pointerDownPos = { x: 0, y: 0 };
  private resizeObserver: ResizeObserver;
  private unsubscribes: Array<() => void> = [];
  private lastHoverRaycastMs = 0;
  private lastStatsEmitMs = 0;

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
    this.renderer.toneMappingExposure = 1.05;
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
    this.renderer.domElement.style.touchAction = 'none';
    this.renderer.domElement.setAttribute('data-testid', 'novera-webgl-canvas');
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();

    this.camera = new THREE.PerspectiveCamera(48, width / height, 0.2, 4000);
    this.camera.position.set(22, 16, 26);

    this.envRig = new EnvironmentRig(this.scene, this.renderer, this.isSoftwareGl);
    this.envRig.apply(this.world.getEnvironment());

    // Subtle spatial reference grid & origin axes (NOT terrain)
    this.gridHelper = new THREE.GridHelper(120, 60, 0x3b4454, 0x1e2430);
    (this.gridHelper.material as THREE.Material).transparent = true;
    (this.gridHelper.material as THREE.Material).opacity = this.world.getEnvironment().skyDomeEnabled
      ? 0.22
      : 0.45;
    this.scene.add(this.gridHelper);

    this.axesHelper = new THREE.AxesHelper(3);
    this.axesHelper.position.set(0, 0.01, 0);
    this.scene.add(this.axesHelper);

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

    // Touch-friendly OrbitControls (1-finger orbit, 2-finger pinch zoom & pan)
    this.orbitControls = new OrbitControls(this.camera, this.renderer.domElement);
    this.orbitControls.enableDamping = !this.isSoftwareGl;
    this.orbitControls.dampingFactor = 0.08;
    this.orbitControls.maxDistance = 1200;
    this.orbitControls.minDistance = 1.5;
    this.orbitControls.touches = {
      ONE: THREE.TOUCH.ROTATE,
      TWO: THREE.TOUCH.DOLLY_PAN,
    };

    this.orbitControls.addEventListener('start', () => {
      this.cameraTransition = null;
    });
    this.orbitControls.addEventListener('change', () => {
      this.envRig.updateShadowFocus(this.orbitControls.target.x, this.orbitControls.target.z);
      this.updateLocalLightBudget();
      this.requestRender();
    });

    this.bindEvents();

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    this.unsubscribes.push(
      this.world.events.on('entity:added', (ent) => this.syncEntityAdded(ent)),
      this.world.events.on('entity:updated', (ent) => this.syncEntityUpdated(ent)),
      this.world.events.on('entity:removed', ({ id }) => this.syncEntityRemoved(id)),
      this.world.events.on('world:cleared', () => this.clearSceneEntities()),
      this.world.events.on('environment:changed', (cfg) => {
        this.envRig.apply(cfg);
        (this.gridHelper.material as THREE.Material).opacity = cfg.skyDomeEnabled ? 0.22 : 0.45;
        this.requestRender();
      }),
      this.extensions.events.on('extensions:changed', () => {
        this.rebuildAllEntities();
        this.requestRender();
      }),
    );

    for (const ent of this.world.getAllEntities()) {
      this.syncEntityAdded(ent);
    }

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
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
      const dist = Math.hypot(
        e.clientX - this.pointerDownPos.x,
        e.clientY - this.pointerDownPos.y,
      );
      if (dist > 8 || (e.pointerType === 'mouse' && e.button !== 0)) return;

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
        this.placementRotationY += THREE.MathUtils.degToRad(15);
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

    const onWindowResize = () => this.handleResize();

    dom.addEventListener('pointerdown', onPointerDown);
    dom.addEventListener('pointermove', onPointerMove);
    dom.addEventListener('pointerup', onPointerUp);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('resize', onWindowResize);

    this.unsubscribes.push(() => {
      dom.removeEventListener('pointerdown', onPointerDown);
      dom.removeEventListener('pointermove', onPointerMove);
      dom.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('resize', onWindowResize);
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
    this.raycaster.setFromCamera(ndc, this.camera);

    const pickables: THREE.Object3D[] = [];
    for (const node of this.entityNodes.values()) {
      const ent = this.world.getEntity(node.entityId);
      if (ent && ent.visible && !ent.locked) {
        pickables.push(node.group);
      }
    }

    const hits = this.raycaster.intersectObjects(pickables, true);
    if (hits.length === 0) {
      this.setSelectedEntityId(null);
      this.callbacks.onSelectEntity?.(null);
      return;
    }

    let obj: THREE.Object3D | null = hits[0].object;
    let hitEntityId: string | null = null;
    while (obj) {
      if (typeof obj.userData?.entityId === 'string') {
        hitEntityId = obj.userData.entityId;
        break;
      }
      obj = obj.parent;
    }

    this.setSelectedEntityId(hitEntityId);
    this.callbacks.onSelectEntity?.(hitEntityId);
  }

  private updatePlacementPreview(e: PointerEvent): void {
    if (!this.placementAsset) return;
    const ndc = this.getMouseNDC(e);
    this.raycaster.setFromCamera(ndc, this.camera);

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

    const isSurfaceAsset = Boolean(this.placementAsset.surfaceCapabilities?.length);
    if (!hitPoint) {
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
      allowVoidPlane: true,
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
        THREE,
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

  rotatePlacementPreview(): void {
    if (!this.placementAsset || !this.ghostGroup) return;
    this.placementRotationY += THREE.MathUtils.degToRad(15);
    this.ghostGroup.rotation.y = this.placementRotationY;
    this.requestRender();
  }

  private buildEntityNode(entity: WorldEntity): EntitySceneNode {
    const liveObj = this.extensions.getLiveObject(entity.id);
    const asset = this.extensions.getAsset(entity.assetId);
    const ownerId = asset ? `ext:${asset.extensionId}` : `fallback:${entity.id}`;

    let visual: THREE.Object3D;
    let usingFallback = false;

    if (liveObj) {
      visual = liveObj.clone(true);
    } else if (asset) {
      visual = asset.buildMesh({
        entity,
        THREE,
        acquireGeometry: (k, f) => this.resources.acquireGeometry(k, ownerId, f),
        acquireMaterial: (k, f) => this.resources.acquireMaterial(k, ownerId, f),
        acquireTexture: (k, f) => this.resources.acquireTexture(k, ownerId, f),
      });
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
    const lights: THREE.Light[] = [];

    group.traverse((child) => {
      if (child instanceof THREE.Mesh && entity.surfaceCapabilities?.length) {
        surfaceMeshes.push(child);
      }
      if (child instanceof THREE.Light) {
        child.userData.baseIntensity = child.intensity;
        lights.push(child);
      }
    });

    if (entity.localLights) {
      for (const spec of entity.localLights) {
        const light = this.createThreeLocalLight(spec);
        light.userData.baseIntensity = spec.enabled ? spec.intensity : 0;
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
      return spot;
    }
    const point = new THREE.PointLight(
      spec.color,
      spec.enabled ? spec.intensity : 0,
      spec.distance,
      spec.decay,
    );
    point.position.set(spec.offset.x, spec.offset.y, spec.offset.z);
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
    this.syncEntityRemoved(entity.id);
    const rebuilt = this.buildEntityNode(entity);
    this.scene.add(rebuilt.group);
    this.entityNodes.set(entity.id, rebuilt);

    if (this.selectedId === entity.id) {
      this.refreshSelectionBox();
    }
    this.updateLocalLightBudget();
    this.requestRender();
  }

  private syncEntityRemoved(id: string): void {
    const node = this.entityNodes.get(id);
    if (!node) return;
    this.scene.remove(node.group);
    this.resources.disposeObject3D(node.group);
    this.entityNodes.delete(id);
    if (this.selectedId === id) {
      this.selectedId = null;
      this.refreshSelectionBox();
    }
    this.requestRender();
  }

  private clearSceneEntities(): void {
    for (const node of this.entityNodes.values()) {
      this.scene.remove(node.group);
      this.resources.disposeObject3D(node.group);
    }
    this.entityNodes.clear();
    this.selectedId = null;
    this.refreshSelectionBox();
    this.requestRender();
  }

  private rebuildAllEntities(): void {
    for (const ent of this.world.getAllEntities()) {
      this.syncEntityUpdated(ent);
    }
  }

  private updateLocalLightBudget(): void {
    const candidates: Array<{ light: THREE.Light; distSq: number; base: number }> = [];
    for (const node of this.entityNodes.values()) {
      for (const light of node.lights) {
        const base = Number(light.userData.baseIntensity ?? light.intensity);
        if (base <= 0) {
          light.intensity = 0;
          continue;
        }
        light.getWorldPosition(_vec3A);
        const distSq = _vec3A.distanceToSquared(this.camera.position);
        candidates.push({ light, distSq, base });
      }
    }
    candidates.sort((a, b) => a.distSq - b.distSq);
    const maxLights = this.isSoftwareGl ? 3 : 6;
    candidates.forEach((item, idx) => {
      item.light.intensity = idx < maxLights ? item.base : 0;
    });
  }

  setSelectedEntityId(id: string | null): void {
    this.selectedId = id && this.entityNodes.has(id) ? id : null;
    this.refreshSelectionBox();
    this.requestRender();
  }

  private refreshSelectionBox(): void {
    if (this.selectionBox) {
      this.scene.remove(this.selectionBox);
      this.selectionBox.dispose();
      this.selectionBox = null;
    }
    if (this.selectedId) {
      const node = this.entityNodes.get(this.selectedId);
      if (node) {
        this.selectionBox = new THREE.BoxHelper(node.group, 0x3b82f6);
        this.scene.add(this.selectionBox);
      }
    }
  }

  setCameraView(position: Vec3, target: Vec3, instant = false): void {
    if (instant || this.isSoftwareGl) {
      this.camera.position.set(position.x, position.y, position.z);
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

  resetCamera(): void {
    this.setCameraView({ x: 22, y: 16, z: 26 }, { x: 0, y: 0, z: 0 });
  }

  focusSelected(): void {
    if (!this.selectedId) {
      this.resetCamera();
      return;
    }
    const node = this.entityNodes.get(this.selectedId);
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

  getCurrentCameraPose(): { position: Vec3; target: Vec3; fov: number } {
    return {
      position: {
        x: Math.round(this.camera.position.x * 100) / 100,
        y: Math.round(this.camera.position.y * 100) / 100,
        z: Math.round(this.camera.position.z * 100) / 100,
      },
      target: {
        x: Math.round(this.orbitControls.target.x * 100) / 100,
        y: Math.round(this.orbitControls.target.y * 100) / 100,
        z: Math.round(this.orbitControls.target.z * 100) / 100,
      },
      fov: this.camera.fov,
    };
  }

  updateSettings(patch: Partial<StudioEngineSettings>): void {
    this.settings = { ...this.settings, ...patch };
    this.gridHelper.visible = this.settings.gridVisible;
    this.axesHelper.visible = this.settings.gridVisible;
    this.voidPlaneMesh.visible = this.settings.voidPlaneHelperEnabled;
    this.requestRender();
  }

  getSettings(): StudioEngineSettings {
    return { ...this.settings };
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

    const now = performance.now();
    const dt = this.lastTickMs > 0 ? Math.min(0.1, (now - this.lastTickMs) / 1000) : 0.016;
    this.lastTickMs = now;

    if (this.keysHeld.size > 0 && !this.placementAsset) {
      const moveSpeed = 24 * dt;
      const forward = new THREE.Vector3();
      this.camera.getWorldDirection(forward);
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
        this.camera.position.add(delta);
        this.orbitControls.target.add(delta);
        this.renderDirty = true;
      }
    }

    if (this.cameraTransition) {
      const lambda = 10;
      const pos = this.camera.position;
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

    this.orbitControls.update();
    this.renderer.render(this.scene, this.camera);

    if (now - this.lastStatsEmitMs > 400) {
      this.lastStatsEmitMs = now;
      this.callbacks.onStatsTick?.({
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
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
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
