import type {
  ProjectDocument,
  SerializedSceneObject,
  Vec3,
  WorldWorkspaceData,
  WorldWorkspaceEntry,
} from '../core/types';

export const NOVERA_PROJECT_SCHEMA_VERSION = 3;

export function createEmptyWorkspace(): WorldWorkspaceData {
  return {
    entryFile: null,
    entries: {},
  };
}

export function createEmptyProjectDocument(name = 'Untitled World'): ProjectDocument {
  const now = new Date().toISOString();
  return {
    schemaVersion: NOVERA_PROJECT_SCHEMA_VERSION,
    id: `proj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    name,
    createdAt: now,
    updatedAt: now,
    camera: {
      position: { x: 14, y: 10, z: 18 },
      target: { x: 0, y: 0, z: 0 },
      fov: 50,
    },
    sceneBackground: null,
    sceneFog: null,
    sceneObjects: [],
    workspace: createEmptyWorkspace(),
    extensionStates: [],
    settings: {
      showReferenceGrid: false,
    },
  };
}

function isVec3(v: unknown): v is Vec3 {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.x === 'number' &&
    Number.isFinite(o.x) &&
    typeof o.y === 'number' &&
    Number.isFinite(o.y) &&
    typeof o.z === 'number' &&
    Number.isFinite(o.z)
  );
}

export interface ProjectValidationResult {
  valid: boolean;
  errors: string[];
}

export function validateProjectDocument(raw: unknown): ProjectValidationResult {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object') {
    return { valid: false, errors: ['Project payload must be a JSON object.'] };
  }
  const doc = raw as Record<string, unknown>;
  if (typeof doc.id !== 'string' || !doc.id.trim()) {
    errors.push('Missing project id.');
  }
  if (typeof doc.name !== 'string') {
    errors.push('Missing project name.');
  }
  if (doc.sceneObjects !== undefined && !Array.isArray(doc.sceneObjects)) {
    errors.push('sceneObjects must be an array.');
  }
  return { valid: errors.length === 0, errors };
}

function normalizeWorkspaceData(rawWorkspace: unknown): WorldWorkspaceData {
  if (!rawWorkspace || typeof rawWorkspace !== 'object') {
    return createEmptyWorkspace();
  }
  const ws = rawWorkspace as Record<string, unknown>;
  const entries: Record<string, WorldWorkspaceEntry> = {};
  if (ws.entries && typeof ws.entries === 'object') {
    for (const [key, val] of Object.entries(ws.entries as Record<string, unknown>)) {
      if (!val || typeof val !== 'object') continue;
      const item = val as Partial<WorldWorkspaceEntry>;
      const cleanPath = String(item.path || key)
        .replace(/\\/g, '/')
        .replace(/^\/+|\/+$/g, '')
        .replace(/\/{2,}/g, '/');
      if (!cleanPath) continue;
      const type = item.type === 'folder' ? 'folder' : 'file';
      entries[cleanPath] = {
        path: cleanPath,
        type,
        ...(type === 'file'
          ? {
              content: typeof item.content === 'string' ? item.content : '',
              encoding: item.encoding === 'dataUrl' ? 'dataUrl' : 'text',
              ...(typeof item.mimeType === 'string' ? { mimeType: item.mimeType } : {}),
              ...(typeof item.size === 'number' ? { size: item.size } : {}),
            }
          : {}),
        updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : Date.now(),
      };
    }
  }

  let entryFile: string | null =
    typeof ws.entryFile === 'string' && ws.entryFile.trim()
      ? ws.entryFile.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
      : null;
  if (entryFile && entries[entryFile]?.type !== 'file') {
    entryFile = null;
  }

  return { entryFile, entries };
}

export function migrateAndNormalizeProject(raw: unknown): ProjectDocument {
  const check = validateProjectDocument(raw);
  if (!check.valid) {
    throw new Error(`Invalid project data: ${check.errors.join(' ')}`);
  }

  const src = raw as Record<string, unknown>;
  const base = createEmptyProjectDocument(String(src.name || 'Untitled World'));
  const cam = (src.camera ?? src.viewportCamera) as Record<string, unknown> | undefined;
  const settings = (src.settings ?? {}) as Record<string, unknown>;

  const sceneObjects: SerializedSceneObject[] = Array.isArray(src.sceneObjects)
    ? (src.sceneObjects as SerializedSceneObject[])
    : [];

  return {
    schemaVersion: NOVERA_PROJECT_SCHEMA_VERSION,
    id: String(src.id),
    name: String(src.name || 'Untitled World'),
    createdAt: typeof src.createdAt === 'string' ? src.createdAt : base.createdAt,
    updatedAt: typeof src.updatedAt === 'string' ? src.updatedAt : base.updatedAt,
    camera: {
      position: cam && isVec3(cam.position) ? { ...cam.position } : base.camera.position,
      target: cam && isVec3(cam.target) ? { ...cam.target } : base.camera.target,
      fov: cam && typeof cam.fov === 'number' ? cam.fov : base.camera.fov,
    },
    sceneBackground:
      typeof src.sceneBackground === 'string' ? src.sceneBackground : null,
    sceneFog:
      src.sceneFog && typeof src.sceneFog === 'object'
        ? structuredClone(src.sceneFog as ProjectDocument['sceneFog'])
        : null,
    sceneObjects: structuredClone(sceneObjects),
    workspace: normalizeWorkspaceData(src.workspace),
    extensionStates: Array.isArray(src.extensionStates)
      ? structuredClone(src.extensionStates as ProjectDocument['extensionStates'])
      : [],
    embeddedExtensions: Array.isArray(src.embeddedExtensions)
      ? structuredClone(src.embeddedExtensions as ProjectDocument['embeddedExtensions'])
      : undefined,
    settings: {
      showReferenceGrid: Boolean(settings.showReferenceGrid),
    },
    extra:
      src.extra && typeof src.extra === 'object'
        ? structuredClone(src.extra as Record<string, unknown>)
        : undefined,
  };
}
