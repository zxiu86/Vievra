import type * as THREE from 'three';
import type {
  EntityGeometrySnapshot,
  EnvironmentConfig,
  LocalLightSpec,
  PivotMode,
  ProceduralMeshPartSpec,
  RegisteredSurface,
  SurfaceCapability,
  Vec3,
  WorldEntity,
} from '../core/types';

export const NOVERA_EXTENSION_API_VERSION = '1.0.0';

export type ExtensionCapability =
  | 'assets'
  | 'surfaces'
  | 'tools'
  | 'lighting'
  | 'environment';

export interface ExtensionManifest {
  id: string;
  name: string;
  version: string;
  apiVersion: string;
  author: string;
  description: string;
  categories?: string[];
  capabilities: ExtensionCapability[];
  dependencies?: string[];
}

export interface StoredExtensionPackage {
  manifest: ExtensionManifest;
  code: string;
  enabled: boolean;
  builtIn: boolean;
  updatedAt: number;
}

export interface AssetBuildContext {
  entity: WorldEntity;
  THREE: typeof THREE;
  acquireGeometry: (key: string, factory: () => THREE.BufferGeometry) => THREE.BufferGeometry;
  acquireMaterial: (key: string, factory: () => THREE.Material) => THREE.Material;
  acquireTexture: (key: string, factory: () => THREE.Texture) => THREE.Texture;
}

export interface AssetDefinition {
  id: string;
  extensionId: string;
  name: string;
  category: string;
  description: string;
  iconColor: string;
  footprint: Vec3;
  pivot: PivotMode;
  defaultProperties: Record<string, unknown>;
  surfaceCapabilities?: SurfaceCapability[];
  requiredPlacementSurface?: SurfaceCapability;
  defaultLocalLights?: LocalLightSpec[];
  buildMesh: (ctx: AssetBuildContext) => THREE.Object3D;
  createSurface?: (entity: WorldEntity) => Omit<RegisteredSurface, 'extensionId'> | null;
  createSnapshot?: (entity: WorldEntity) => EntityGeometrySnapshot;
}

export interface ExtensionToolDefinition {
  id: string;
  extensionId: string;
  label: string;
  description: string;
  action: () => void | Promise<void>;
}

export interface WorldAddOptions {
  /** Optional local id for idempotent updates across extension reloads */
  id?: string;
  name?: string;
  category?: string;
  position?: Vec3 | [number, number, number];
  rotation?: Vec3 | [number, number, number];
  scale?: Vec3 | [number, number, number];
  pivot?: PivotMode;
  /** Marks this object as a surface others can snap onto */
  surface?: boolean | SurfaceCapability[];
  /** Custom height sampler for uneven terrain surfaces */
  getHeightAt?: (worldX: number, worldZ: number) => number | null;
}

/**
 * Documented Runtime API passed into every NOVERA extension's `activate(novera)`.
 */
export interface NoveraExtensionContext {
  readonly extensionId: string;
  readonly apiVersion: string;
  readonly THREE: typeof THREE;
  readonly world: {
    add: (object: THREE.Object3D, options?: WorldAddOptions) => WorldEntity;
    remove: (entityId: string) => boolean;
    getEntities: () => WorldEntity[];
    sampleSurface: (worldX: number, worldZ: number) => number | null;
  };
  readonly environment: {
    set: (patch: Partial<EnvironmentConfig>) => void;
    get: () => EnvironmentConfig;
    reset: () => void;
  };
  registerAsset(asset: Omit<AssetDefinition, 'extensionId'>): void;
  registerTool(tool: Omit<ExtensionToolDefinition, 'extensionId'>): void;
  onCleanup(fn: () => void): void;
}

export interface NoveraExtension {
  manifest: ExtensionManifest;
  code?: string;
  activate(ctx: NoveraExtensionContext): void | Promise<void>;
  deactivate?(): void | Promise<void>;
}

export interface CustomExtensionPackage {
  manifest: ExtensionManifest;
  code?: string;
  assets?: Array<{
    id: string;
    name: string;
    category: string;
    description: string;
    iconColor?: string;
    footprint: Vec3;
    pivot?: PivotMode;
    surfaceCapabilities?: SurfaceCapability[];
    parts: ProceduralMeshPartSpec[];
    localLights?: LocalLightSpec[];
  }>;
}
