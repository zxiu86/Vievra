export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Transform {
  position: Vec3;
  /** Euler rotation in radians (XYZ order) */
  rotation: Vec3;
  scale: Vec3;
}

export type PivotMode = 'bottom-center' | 'center' | 'origin';

export type SurfaceCapability =
  | 'placeable'
  | 'walkable'
  | 'collidable'
  | 'buildable'
  | 'snap-target'
  | 'terrain'
  | 'road'
  | 'roof'
  | 'water'
  | 'custom';

export interface RegisteredSurface {
  id: string;
  entityId: string;
  extensionId: string;
  label: string;
  capabilities: SurfaceCapability[];
  bounds: {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    minZ: number;
    maxZ: number;
  };
  /** Optional deterministic height evaluator in world coordinates */
  getHeightAt?: (worldX: number, worldZ: number) => number | null;
  /** Optional normal evaluator in world coordinates */
  getNormalAt?: (worldX: number, worldZ: number) => Vec3;
}

export interface LocalLightSpec {
  id: string;
  type: 'point' | 'spot';
  color: string;
  intensity: number;
  distance: number;
  decay: number;
  offset: Vec3;
  enabled: boolean;
  /** Spot light cone angle in radians */
  angle?: number;
  penumbra?: number;
}

export interface MaterialOverride {
  primaryColor?: string;
  accentColor?: string;
  roughness?: number;
  metalness?: number;
  opacity?: number;
}

export interface ProceduralMeshPartSpec {
  kind: 'box' | 'cylinder' | 'cone' | 'sphere' | 'plane' | 'torus';
  args: number[];
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
  color: string;
  roughness: number;
  metalness: number;
  emissive?: string;
  emissiveIntensity?: number;
  transparent?: boolean;
  opacity?: number;
  castShadow?: boolean;
  receiveShadow?: boolean;
}

/**
 * Portable snapshot stored inside project data so placed entities survive
 * disabling or uninstalling the extension that originally created them.
 */
export interface EntityGeometrySnapshot {
  footprint: Vec3;
  pivot: PivotMode;
  parts: ProceduralMeshPartSpec[];
}

export interface WorldEntity {
  id: string;
  name: string;
  assetId: string;
  extensionId: string;
  extensionVersion: string;
  category: string;
  transform: Transform;
  pivot: PivotMode;
  /** Bounding size in local units */
  footprint: Vec3;
  /** Surface capabilities if this entity also acts as a placeable surface */
  surfaceCapabilities?: SurfaceCapability[];
  /** Custom asset/extension parameters */
  properties: Record<string, unknown>;
  /** Material overrides editable in Inspector */
  materialOverride?: MaterialOverride;
  /** Genuine local lights attached to this instance */
  localLights?: LocalLightSpec[];
  /** Fallback visual geometry snapshot if source extension is disabled/removed */
  snapshot?: EntityGeometrySnapshot;
  visible: boolean;
  locked: boolean;
  createdAt: number;
  updatedAt: number;
  /** Preserved unknown fields for forward/backward schema compatibility */
  unknownFields?: Record<string, unknown>;
}

export interface EnvironmentConfig {
  enabled: boolean;
  preset: 'empty-studio' | 'clear-day' | 'golden-hour' | 'overcast' | 'night-city';
  backgroundColor: string;
  sunEnabled: boolean;
  sunElevation: number; // degrees: -15 to 90
  sunAzimuth: number; // degrees: 0 to 360
  sunIntensity: number;
  sunColor: string;
  hemiIntensity: number;
  skyColor: string;
  groundColor: string;
  fogEnabled: boolean;
  fogDensity: number;
  fogColor: string;
  skyDomeEnabled: boolean;
  shadowsEnabled: boolean;
  exposure: number;
}

export interface DirectorCamera {
  id: string;
  name: string;
  position: Vec3;
  target: Vec3;
  fov: number;
  aspectPreset: '9:16' | '16:9' | '1:1' | 'free';
}

export type KeyframeProperty =
  | 'position.x'
  | 'position.y'
  | 'position.z'
  | 'rotation.x'
  | 'rotation.y'
  | 'rotation.z'
  | 'scale.x'
  | 'scale.y'
  | 'scale.z'
  | 'fov'
  | 'sunElevation';

export interface TimelineKeyframe {
  id: string;
  time: number; // seconds
  value: number;
  easing: 'linear' | 'smooth' | 'step';
}

export interface TimelineTrack {
  id: string;
  targetType: 'entity' | 'camera' | 'environment';
  targetId: string;
  property: KeyframeProperty;
  label: string;
  keyframes: TimelineKeyframe[];
}

export interface TimelineState {
  duration: number;
  fps: number;
  tracks: TimelineTrack[];
}

export interface WorldBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  allocatedChunks: number;
  entityCount: number;
}

export interface ProjectExtensionRef {
  id: string;
  version: string;
  enabled: boolean;
}

export interface ProjectDocument {
  schemaVersion: number;
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  environment: EnvironmentConfig;
  viewportCamera: {
    position: Vec3;
    target: Vec3;
    fov: number;
    projection: 'perspective' | 'orthographic';
  };
  directorCameras: DirectorCamera[];
  activeDirectorCameraId: string | null;
  entities: WorldEntity[];
  timeline: TimelineState;
  extensionRefs: ProjectExtensionRef[];
  settings: {
    gridVisible: boolean;
    gridSize: number;
    snapEnabled: boolean;
    snapStep: number;
    rotationSnapDeg: number;
    voidPlaneHelperEnabled: boolean;
    helpersVisible: boolean;
  };
  /** Preserved unknown top-level data for forward/backward compatibility */
  extra?: Record<string, unknown>;
}

export interface RenderExportConfig {
  cameraId: string | 'viewport';
  aspectPreset: '9:16' | '16:9' | '1:1';
  width: number;
  height: number;
  fps: number;
  duration: number;
  format: 'webm' | 'png-sequence' | 'png-still';
  shadows: boolean;
}

export const DEFAULT_EMPTY_ENVIRONMENT: EnvironmentConfig = {
  enabled: false,
  preset: 'empty-studio',
  backgroundColor: '#0d0f13',
  sunEnabled: true,
  sunElevation: 38,
  sunAzimuth: 135,
  sunIntensity: 1.8,
  sunColor: '#fff5e4',
  hemiIntensity: 0.55,
  skyColor: '#8fb4dc',
  groundColor: '#252932',
  fogEnabled: false,
  fogDensity: 0.0028,
  fogColor: '#1a202c',
  skyDomeEnabled: false,
  shadowsEnabled: true,
  exposure: 1.08,
};
