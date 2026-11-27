import {
  DEFAULT_EMPTY_ENVIRONMENT,
  type ProjectDocument,
  type ProjectExtensionRef,
  type Vec3,
  type WorldEntity,
} from '../core/types';

export const NOVERA_PROJECT_SCHEMA_VERSION = 1;

export function createEmptyProjectDocument(name = 'Untitled World'): ProjectDocument {
  const now = new Date().toISOString();
  return {
    schemaVersion: NOVERA_PROJECT_SCHEMA_VERSION,
    id: `proj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    name,
    createdAt: now,
    updatedAt: now,
    environment: { ...DEFAULT_EMPTY_ENVIRONMENT },
    viewportCamera: {
      position: { x: 24, y: 18, z: 28 },
      target: { x: 0, y: 0, z: 0 },
      fov: 48,
      projection: 'perspective',
    },
    directorCameras: [],
    activeDirectorCameraId: null,
    entities: [],
    timeline: {
      duration: 10,
      fps: 30,
      tracks: [],
    },
    extensionRefs: [],
    settings: {
      gridVisible: true,
      gridSize: 120,
      snapEnabled: true,
      snapStep: 1,
      rotationSnapDeg: 15,
      voidPlaneHelperEnabled: false,
      helpersVisible: true,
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

export interface ValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export function validateProjectDocument(raw: unknown): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!raw || typeof raw !== 'object') {
    return { valid: false, errors: ['Project payload must be a JSON object.'], warnings };
  }

  const doc = raw as Record<string, unknown>;
  if (typeof doc.schemaVersion !== 'number') {
    errors.push('Missing numeric schemaVersion.');
  }
  if (typeof doc.id !== 'string' || !doc.id.trim()) {
    errors.push('Missing project id.');
  }
  if (typeof doc.name !== 'string') {
    errors.push('Missing project name.');
  }
  if (!Array.isArray(doc.entities)) {
    errors.push('Missing entities array.');
  } else {
    doc.entities.forEach((ent, idx) => {
      if (!ent || typeof ent !== 'object') {
        errors.push(`Entity at index ${idx} is not an object.`);
        return;
      }
      const e = ent as Record<string, unknown>;
      if (typeof e.id !== 'string' || !e.id) errors.push(`Entity[${idx}] missing id.`);
      if (typeof e.assetId !== 'string') errors.push(`Entity[${idx}] missing assetId.`);
      const t = e.transform as Record<string, unknown> | undefined;
      if (!t || !isVec3(t.position) || !isVec3(t.rotation) || !isVec3(t.scale)) {
        errors.push(`Entity[${idx}] has invalid transform.`);
      }
    });
  }

  if (typeof doc.schemaVersion === 'number' && doc.schemaVersion > NOVERA_PROJECT_SCHEMA_VERSION) {
    warnings.push(
      `Project schema v${doc.schemaVersion} is newer than studio v${NOVERA_PROJECT_SCHEMA_VERSION}; unknown fields will be preserved.`,
    );
  }

  return { valid: errors.length === 0, errors, warnings };
}

const KNOWN_PROJECT_KEYS = new Set([
  'schemaVersion',
  'id',
  'name',
  'createdAt',
  'updatedAt',
  'environment',
  'viewportCamera',
  'directorCameras',
  'activeDirectorCameraId',
  'entities',
  'timeline',
  'extensionRefs',
  'settings',
  'extra',
]);

const KNOWN_ENTITY_KEYS = new Set([
  'id',
  'name',
  'assetId',
  'extensionId',
  'extensionVersion',
  'category',
  'transform',
  'pivot',
  'footprint',
  'surfaceCapabilities',
  'properties',
  'materialOverride',
  'localLights',
  'snapshot',
  'visible',
  'locked',
  'createdAt',
  'updatedAt',
  'unknownFields',
]);

/**
 * Migrates and normalizes a raw parsed project JSON object into a valid
 * `ProjectDocument`, preserving all unknown top-level and entity-level fields.
 */
export function migrateAndNormalizeProject(raw: unknown): ProjectDocument {
  const validation = validateProjectDocument(raw);
  if (!validation.valid) {
    throw new Error(`Invalid project file: ${validation.errors.join(' ')}`);
  }

  const src = raw as Record<string, unknown>;
  const base = createEmptyProjectDocument(String(src.name || 'Loaded World'));

  // Preserve unknown top-level keys without silent loss
  const preservedExtra: Record<string, unknown> =
    src.extra && typeof src.extra === 'object'
      ? { ...(src.extra as Record<string, unknown>) }
      : {};

  for (const [k, v] of Object.entries(src)) {
    if (!KNOWN_PROJECT_KEYS.has(k)) {
      preservedExtra[k] = v;
    }
  }

  const rawEntities = Array.isArray(src.entities) ? src.entities : [];
  const normalizedEntities: WorldEntity[] = rawEntities.map((item) => {
    const e = item as Record<string, unknown>;
    const unknownFields: Record<string, unknown> =
      e.unknownFields && typeof e.unknownFields === 'object'
        ? { ...(e.unknownFields as Record<string, unknown>) }
        : {};
    for (const [k, v] of Object.entries(e)) {
      if (!KNOWN_ENTITY_KEYS.has(k)) {
        unknownFields[k] = v;
      }
    }

    return {
      id: String(e.id),
      name: typeof e.name === 'string' ? e.name : 'Object',
      assetId: String(e.assetId),
      extensionId: typeof e.extensionId === 'string' ? e.extensionId : 'unknown',
      extensionVersion: typeof e.extensionVersion === 'string' ? e.extensionVersion : '0.0.0',
      category: typeof e.category === 'string' ? e.category : 'Custom',
      transform: structuredClone(e.transform as WorldEntity['transform']),
      pivot:
        e.pivot === 'center' || e.pivot === 'origin' || e.pivot === 'bottom-center'
          ? e.pivot
          : 'bottom-center',
      footprint: isVec3(e.footprint) ? { ...e.footprint } : { x: 2, y: 2, z: 2 },
      surfaceCapabilities: Array.isArray(e.surfaceCapabilities)
        ? (e.surfaceCapabilities as WorldEntity['surfaceCapabilities'])
        : undefined,
      properties:
        e.properties && typeof e.properties === 'object'
          ? structuredClone(e.properties as Record<string, unknown>)
          : {},
      materialOverride:
        e.materialOverride && typeof e.materialOverride === 'object'
          ? structuredClone(e.materialOverride as WorldEntity['materialOverride'])
          : undefined,
      localLights: Array.isArray(e.localLights)
        ? structuredClone(e.localLights as WorldEntity['localLights'])
        : undefined,
      snapshot:
        e.snapshot && typeof e.snapshot === 'object'
          ? structuredClone(e.snapshot as WorldEntity['snapshot'])
          : undefined,
      visible: typeof e.visible === 'boolean' ? e.visible : true,
      locked: typeof e.locked === 'boolean' ? e.locked : false,
      createdAt: typeof e.createdAt === 'number' ? e.createdAt : Date.now(),
      updatedAt: typeof e.updatedAt === 'number' ? e.updatedAt : Date.now(),
      unknownFields: Object.keys(unknownFields).length > 0 ? unknownFields : undefined,
    };
  });

  const envSrc =
    src.environment && typeof src.environment === 'object'
      ? (src.environment as Partial<ProjectDocument['environment']>)
      : {};
  const camSrc =
    src.viewportCamera && typeof src.viewportCamera === 'object'
      ? (src.viewportCamera as Partial<ProjectDocument['viewportCamera']>)
      : {};
  const settingsSrc =
    src.settings && typeof src.settings === 'object'
      ? (src.settings as Partial<ProjectDocument['settings']>)
      : {};
  const timelineSrc =
    src.timeline && typeof src.timeline === 'object'
      ? (src.timeline as Partial<ProjectDocument['timeline']>)
      : {};

  return {
    schemaVersion:
      typeof src.schemaVersion === 'number'
        ? Math.max(src.schemaVersion, NOVERA_PROJECT_SCHEMA_VERSION)
        : NOVERA_PROJECT_SCHEMA_VERSION,
    id: String(src.id),
    name: String(src.name || 'Untitled World'),
    createdAt: typeof src.createdAt === 'string' ? src.createdAt : base.createdAt,
    updatedAt: typeof src.updatedAt === 'string' ? src.updatedAt : base.updatedAt,
    environment: { ...base.environment, ...envSrc },
    viewportCamera: {
      position: isVec3(camSrc.position) ? { ...camSrc.position } : base.viewportCamera.position,
      target: isVec3(camSrc.target) ? { ...camSrc.target } : base.viewportCamera.target,
      fov: typeof camSrc.fov === 'number' ? camSrc.fov : base.viewportCamera.fov,
      projection:
        camSrc.projection === 'orthographic' ? 'orthographic' : 'perspective',
    },
    directorCameras: Array.isArray(src.directorCameras)
      ? structuredClone(src.directorCameras as ProjectDocument['directorCameras'])
      : [],
    activeDirectorCameraId:
      typeof src.activeDirectorCameraId === 'string' ? src.activeDirectorCameraId : null,
    entities: normalizedEntities,
    timeline: {
      duration: typeof timelineSrc.duration === 'number' ? timelineSrc.duration : 10,
      fps: typeof timelineSrc.fps === 'number' ? timelineSrc.fps : 30,
      tracks: Array.isArray(timelineSrc.tracks) ? structuredClone(timelineSrc.tracks) : [],
    },
    extensionRefs: Array.isArray(src.extensionRefs)
      ? structuredClone(src.extensionRefs as ProjectExtensionRef[])
      : [],
    settings: { ...base.settings, ...settingsSrc },
    extra: Object.keys(preservedExtra).length > 0 ? preservedExtra : undefined,
  };
}
