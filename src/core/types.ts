import type { StoredExtension } from '../extensions/ExtensionTypes';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface AppSettings {
  showReferenceGrid: boolean;
}

export interface SerializedSceneObject {
  uuid: string;
  ownerExtensionId?: string;
  json: Record<string, unknown>;
}

export interface SerializedFog {
  type: 'fog' | 'fogExp2';
  color: string;
  near?: number;
  far?: number;
  density?: number;
}

export interface ProjectExtensionState {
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
  camera: {
    position: Vec3;
    target: Vec3;
    fov: number;
  };
  sceneBackground: string | null;
  sceneFog: SerializedFog | null;
  sceneObjects: SerializedSceneObject[];
  extensionStates: ProjectExtensionState[];
  /** Included when exporting a project bundle so extensions + resources travel with it */
  embeddedExtensions?: StoredExtension[];
  settings: AppSettings;
  extra?: Record<string, unknown>;
}
