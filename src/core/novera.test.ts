import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { solvePlacement } from './placement/PlacementSystem';
import { ResourceManager } from './resources/ResourceManager';
import { SpatialIndex } from './spatial/SpatialIndex';
import type { WorldEntity } from './types';
import { WorldRuntime } from './world/WorldRuntime';
import {
  NOVERA_EXTENSION_API_VERSION,
  type ExtensionManifest,
  type NoveraExtension,
} from '../extensions/ExtensionAPI';
import {
  compileExtensionFromSource,
  parseJsExtensionFile,
} from '../extensions/ExtensionCodeRunner';
import {
  ExtensionRegistry,
  validateExtensionManifest,
} from '../extensions/ExtensionRegistry';
import { STARTER_EXTENSIONS } from '../extensions/starterExtensions';
import {
  createEmptyProjectDocument,
  migrateAndNormalizeProject,
  validateProjectDocument,
} from '../persistence/ProjectSchema';

function makeTestEntity(overrides: Partial<WorldEntity> = {}): WorldEntity {
  const now = Date.now();
  return {
    id: overrides.id ?? 'ent_1',
    name: overrides.name ?? 'Test Object',
    assetId: overrides.assetId ?? 'test.ext:box',
    extensionId: overrides.extensionId ?? 'test.ext',
    extensionVersion: '1.0.0',
    category: 'Test',
    transform: overrides.transform ?? {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    },
    pivot: overrides.pivot ?? 'bottom-center',
    footprint: overrides.footprint ?? { x: 4, y: 6, z: 4 },
    properties: overrides.properties ?? {},
    visible: true,
    locked: false,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

test('WorldRuntime initializes completely empty with zero terrain, objects, or chunks', () => {
  const world = new WorldRuntime(64);
  assert.equal(world.getEntityCount(), 0);
  assert.equal(world.getAllEntities().length, 0);
  assert.equal(world.getSurfaces().length, 0);
  assert.equal(world.spatial.getAllocatedChunkCount(), 0);
  assert.equal(world.getEnvironment().enabled, false);
  assert.equal(world.getEnvironment().skyDomeEnabled, false);
});

test('All starter extensions are disabled by default so startup world stays empty', () => {
  assert.ok(STARTER_EXTENSIONS.length > 0);
  for (const starter of STARTER_EXTENSIONS) {
    assert.equal(starter.enabled, false);
  }
});

test('SpatialIndex expands dynamically on demand and prunes empty chunks', () => {
  const spatial = new SpatialIndex(64, 5000);
  assert.equal(spatial.getAllocatedChunkCount(), 0);

  spatial.register('a', { x: 0, y: 0, z: 0 }, 2);
  spatial.register('b', { x: 12500, y: 0, z: -8400 }, 5);
  assert.equal(spatial.getAllocatedChunkCount(), 2);

  const bounds = spatial.getWorldBounds();
  assert.ok(bounds.maxX >= 12505);
  assert.ok(bounds.minZ <= -8405);

  const nearOrigin = spatial.queryRadius(1, 1, 10);
  assert.deepEqual(nearOrigin, ['a']);

  const fo = spatial.evaluateFloatingOrigin({ x: 12500, y: 0, z: -8400 });
  assert.equal(fo.shifted, true);
  assert.ok(Math.abs(fo.offset.x - 12500) <= 64);

  spatial.unregister('a');
  spatial.unregister('b');
  assert.equal(spatial.getAllocatedChunkCount(), 0);
});

test('ResourceManager tracks refs and disposes owner resources without leaks', () => {
  const rm = new ResourceManager();
  const g1 = rm.acquireGeometry('box1', 'ext:test', () => new THREE.BoxGeometry(1, 1, 1));
  const g2 = rm.acquireGeometry('box1', 'ext:test', () => new THREE.BoxGeometry(1, 1, 1));
  assert.equal(g1, g2);
  assert.equal(rm.getStats().geometries, 1);
  assert.equal(rm.getStats().totalRefs, 2);

  const disposed = rm.disposeByOwner('ext:test');
  assert.equal(disposed, 1);
  assert.equal(rm.getStats().geometries, 0);
  assert.equal(rm.getStats().disposedCount, 1);
});

test('PlacementSystem resolves height on registered surfaces and rejects void unless allowed', () => {
  const world = new WorldRuntime(64);
  const resNoSurface = solvePlacement(world, {
    worldX: 10,
    worldZ: 10,
    footprint: { x: 4, y: 8, z: 4 },
    scale: { x: 1, y: 1, z: 1 },
    pivot: 'bottom-center',
    snapEnabled: true,
    snapStep: 1,
    allowVoidPlane: false,
  });
  assert.equal(resNoSurface.valid, false);

  world.registerSurface({
    id: 'surf_hill',
    entityId: 'hill_1',
    extensionId: 'novera.terrain',
    label: 'Hill',
    capabilities: ['placeable', 'terrain'],
    bounds: { minX: -20, maxX: 20, minY: 0, maxY: 10, minZ: -20, maxZ: 20 },
    getHeightAt: () => 4.5,
  });

  const resOnHill = solvePlacement(world, {
    worldX: 10.3,
    worldZ: 9.7,
    footprint: { x: 4, y: 8, z: 4 },
    scale: { x: 1, y: 1, z: 1 },
    pivot: 'bottom-center',
    snapEnabled: true,
    snapStep: 1,
  });
  assert.equal(resOnHill.valid, true);
  assert.equal(resOnHill.position.x, 10);
  assert.equal(resOnHill.position.y, 4.5);
  assert.equal(resOnHill.position.z, 10);
});

test('ExtensionCodeRunner compiles JS extensions, extracts @manifest, and reports syntax errors cleanly', () => {
  const manifest: ExtensionManifest = {
    id: 'custom.tower',
    name: 'Tower',
    version: '1.0.0',
    apiVersion: NOVERA_EXTENSION_API_VERSION,
    author: 'Creator',
    description: 'Builds a tower',
    capabilities: ['assets'],
  };

  const valid = compileExtensionFromSource(
    manifest,
    `export function activate(novera) {
      const m = new novera.THREE.Mesh(new novera.THREE.BoxGeometry(2, 8, 2));
      novera.world.add(m, { id: 'tower-1', name: 'Tower 1', position: [0, 0, 0] });
    }`,
  );
  assert.equal(valid.ok, true);

  const invalid = compileExtensionFromSource(manifest, 'export function activate( { broken syntax');
  assert.equal(invalid.ok, false);

  const parsedJs = parseJsExtensionFile(
    'park.js',
    `// @manifest {"id":"custom.park","name":"City Park","version":"1.2.0"}
export function activate(novera) {}`,
  );
  assert.equal(parsedJs.manifest.id, 'custom.park');
  assert.equal(parsedJs.manifest.name, 'City Park');
  assert.equal(parsedJs.manifest.version, '1.2.0');
});

test('ExtensionRegistry runs programmable JS extensions, supports idempotent live reload, rolls back errors, and preserves world objects on disable/uninstall', async () => {
  const world = new WorldRuntime(64);
  const resources = new ResourceManager();
  const registry = new ExtensionRegistry(world, resources);

  const badCheck = validateExtensionManifest({
    id: 'bad.ext',
    name: 'Bad',
    version: '1.0.0',
    apiVersion: '9.0.0',
    capabilities: [],
  });
  assert.equal(badCheck.valid, false);

  // Broken extension isolates failure cleanly
  const brokenExt: NoveraExtension = {
    manifest: {
      id: 'broken.ext',
      name: 'Broken',
      version: '1.0.0',
      apiVersion: NOVERA_EXTENSION_API_VERSION,
      author: 'Test',
      description: 'Throws on activate',
      capabilities: ['assets'],
    },
    activate: () => {
      throw new Error('Simulated extension failure');
    },
  };
  registry.install(brokenExt);
  assert.equal(await registry.activate('broken.ext'), false);
  assert.equal(registry.getExtensionStatus('broken.ext'), 'error');

  // Programmable JS extension adds 3D object + snapshot + surface
  const manifest: ExtensionManifest = {
    id: 'custom.plaza',
    name: 'Civic Plaza',
    version: '1.0.0',
    apiVersion: NOVERA_EXTENSION_API_VERSION,
    author: 'Creator',
    description: 'Procedural plaza',
    capabilities: ['assets', 'surfaces'],
  };
  const v1Code = `export function activate(novera) {
    const mesh = new novera.THREE.Mesh(
      new novera.THREE.BoxGeometry(10, 0.5, 10),
      new novera.THREE.MeshStandardMaterial({ color: '#94a3b8' }),
    );
    novera.world.add(mesh, { id: 'main-plaza', name: 'Main Plaza', position: [0, 0, 0], surface: true });
  }`;
  registry.installFromSource(manifest, v1Code);
  assert.equal(await registry.activate('custom.plaza'), true);
  assert.equal(world.getEntityCount(), 1);
  const entV1 = world.getAllEntities()[0];
  assert.ok(entV1.snapshot?.threeJson);

  // Reload with updated v2 code updates existing object idempotently without duplicating
  const v2Code = `export function activate(novera) {
    const mesh = new novera.THREE.Mesh(
      new novera.THREE.BoxGeometry(20, 0.5, 20),
      new novera.THREE.MeshStandardMaterial({ color: '#cbd5e1' }),
    );
    novera.world.add(mesh, { id: 'main-plaza', name: 'Expanded Plaza', position: [0, 0, 0], surface: true });
  }`;
  const reloadOk = await registry.updateSource('custom.plaza', { ...manifest, version: '1.1.0' }, v2Code, true);
  assert.equal(reloadOk.ok, true);
  assert.equal(world.getEntityCount(), 1);
  assert.equal(world.getAllEntities()[0].name, 'Expanded Plaza');

  // Failed reload keeps extension active with previous version while returning error
  const badReload = await registry.updateSource('custom.plaza', manifest, 'export function activate( {', true);
  assert.equal(badReload.ok, false);
  assert.equal(world.getEntityCount(), 1);

  // Disabling & uninstalling extension preserves the placed world entity + snapshot
  await registry.disable('custom.plaza');
  assert.equal(registry.getExtensionStatus('custom.plaza'), 'disabled');
  assert.equal(world.getEntityCount(), 1);
  assert.ok(world.getAllEntities()[0].snapshot?.threeJson);

  await registry.uninstall('custom.plaza');
  assert.equal(world.getEntityCount(), 1);
});

test('ProjectSchema preserves unknown fields and round-trips entities & settings', () => {
  const doc = createEmptyProjectDocument('Novera Episode 1');
  const ent = makeTestEntity({
    id: 'house_01',
    transform: {
      position: { x: 12, y: 0, z: -6 },
      rotation: { x: 0, y: 1.57, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    },
  });
  doc.entities.push(ent);

  const rawWithUnknown = {
    ...doc,
    schemaVersion: 2,
    futureCommunityPollId: 'reel_ep_01_poll',
    entities: [
      {
        ...ent,
        futurePhysicsMass: 4200,
      },
    ],
  };

  const validation = validateProjectDocument(rawWithUnknown);
  assert.equal(validation.valid, true);
  assert.equal(validation.warnings.length, 1);

  const normalized = migrateAndNormalizeProject(rawWithUnknown);
  assert.equal(normalized.entities.length, 1);
  assert.equal(normalized.entities[0].transform.position.x, 12);
  assert.equal(normalized.extra?.futureCommunityPollId, 'reel_ep_01_poll');
  assert.equal(normalized.entities[0].unknownFields?.futurePhysicsMass, 4200);
});
