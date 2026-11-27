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
  | 'inspector'
  | 'lighting'
  | 'environment'
  | 'timeline';

export interface ExtensionManifest {
  id: string;
  name: string;
  version: string;
  apiVersion: string;
  author: string;
  description: string;
  categories: string[];
  capabilities: ExtensionCapability[];
  dependencies?: string[];
}

export interface InspectorControlSchema {
  key: string;
  label: string;
  type: 'number' | 'boolean' | 'color' | 'select' | 'text';
  min?: number;
  max?: number;
  step?: number;
  options?: { label: string; value: string }[];
}

export interface AssetBuildContext {
  entity: WorldEntity;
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
  inspectorSchema?: InspectorControlSchema[];
  surfaceCapabilities?: SurfaceCapability[];
  requiredPlacementSurface?: SurfaceCapability;
  defaultLocalLights?: LocalLightSpec[];
  /** Builds the live Three.js 3D Object3D for an instance */
  buildMesh: (ctx: AssetBuildContext) => THREE.Object3D;
  /** Optional surface provider registration when placed */
  createSurface?: (entity: WorldEntity) => Omit<RegisteredSurface, 'extensionId'> | null;
  /** Optional portable snapshot so placed objects survive extension removal */
  createSnapshot?: (entity: WorldEntity) => EntityGeometrySnapshot;
}

export interface ExtensionToolDefinition {
  id: string;
  extensionId: string;
  label: string;
  description: string;
  action: () => void;
}

export interface NoveraExtensionContext {
  readonly extensionId: string;
  readonly apiVersion: string;
  registerAsset(asset: Omit<AssetDefinition, 'extensionId'>): void;
  registerTool(tool: Omit<ExtensionToolDefinition, 'extensionId'>): void;
  getWorldEntities(): WorldEntity[];
  updateEnvironment(patch: Partial<EnvironmentConfig>): void;
  getEnvironment(): EnvironmentConfig;
  spawnEntityFromAsset(assetId: string, position: Vec3, properties?: Record<string, unknown>): WorldEntity | null;
  onCleanup(fn: () => void): void;
}

export interface NoveraExtension {
  manifest: ExtensionManifest;
  activate(ctx: NoveraExtensionContext): void | Promise<void>;
  deactivate?(): void | Promise<void>;
}

/**
 * Declarative JSON package schema allowing creators to install new asset
 * extensions at runtime without modifying Core source code.
 */
export interface CustomExtensionPackage {
  manifest: ExtensionManifest;
  assets: Array<{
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
