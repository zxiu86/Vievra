import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { solvePlacement } from './placement/PlacementSystem';
import { ResourceManager } from './resources/ResourceManager';
import { SpatialIndex } from './spatial/SpatialIndex';
import { evaluateTimeline, upsertKeyframe } from './timeline/TimelineEngine';
import type { WorldEntity } from './types';
import { WorldRuntime } from './world/WorldRuntime';
import {
  NOVERA_EXTENSION_API_VERSION,
  type CustomExtensionPackage,
  type NoveraExtension,
} from '../extensions/ExtensionAPI';
import {
  ExtensionRegistry,
  validateExtensionManifest,
} from '../extensions/ExtensionRegistry';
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
});

test('SpatialIndex expands dynamically on demand and prunes empty chunks', () => {
  const spatial = new SpatialIndex(64, 5000);
  assert.equal(spatial.getAllocatedChunkCount(), 0);

  // Register objects at widely separated coordinates (no fixed world boundaries)
  spatial.register('a', { x: 0, y: 0, z: 0 }, 2);
  spatial.register('b', { x: 12500, y: 0, z: -8400 }, 5);
  assert.equal(spatial.getAllocatedChunkCount(), 2);

  const bounds = spatial.getWorldBounds();
  assert.ok(bounds.maxX >= 12505);
  assert.ok(bounds.minZ <= -8405);

  // Query radius finds only nearby entries
  const nearOrigin = spatial.queryRadius(1, 1, 10);
  assert.deepEqual(nearOrigin, ['a']);

  // Floating origin triggers beyond threshold
  const fo = spatial.evaluateFloatingOrigin({ x: 12500, y: 0, z: -8400 });
  assert.equal(fo.shifted, true);
  assert.ok(Math.abs(fo.offset.x - 12500) <= 64);

  // Removing entries prunes empty chunks back to zero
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

test('PlacementSystem refuses placement in empty void unless surface or Void Plane exists', () => {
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

  // Register a sloped surface at (10, 10) returning height 4.5m
  world.registerSurface({
    id: 'surf_hill',
    entityId: 'hill_1',
    extensionId: 'novera.terrain-surfaces',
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

  // Center-pivoted object sits flush with half-height offset
  const resCenterPivot = solvePlacement(world, {
    worldX: 10,
    worldZ: 10,
    footprint: { x: 2, y: 6, z: 2 },
    scale: { x: 1, y: 1, z: 1 },
    pivot: 'center',
    snapEnabled: false,
    snapStep: 1,
  });
  assert.equal(resCenterPivot.position.y, 7.5);
});

test('ExtensionRegistry validates, isolates errors, rolls back broken updates, and preserves placed entities on disable', async () => {
  const world = new WorldRuntime(64);
  const resources = new ResourceManager();
  const registry = new ExtensionRegistry(world, resources);

  // Manifest validation rejects incompatible major apiVersion
  const badCheck = validateExtensionManifest({
    id: 'bad.ext',
    name: 'Bad',
    version: '1.0.0',
    apiVersion: '9.0.0',
    capabilities: [],
  });
  assert.equal(badCheck.valid, false);

  // Broken extension fails cleanly without crashing registry
  const brokenExt: NoveraExtension = {
    manifest: {
      id: 'broken.ext',
      name: 'Broken',
      version: '1.0.0',
      apiVersion: NOVERA_EXTENSION_API_VERSION,
      author: 'Test',
      description: 'Throws on activate',
      categories: [],
      capabilities: ['assets'],
    },
    activate: (ctx) => {
      ctx.registerAsset({
        id: 'partial',
        name: 'Partial',
        category: 'Test',
        description: 'Should roll back',
        iconColor: '#fff',
        footprint: { x: 1, y: 1, z: 1 },
        pivot: 'bottom-center',
        defaultProperties: {},
        buildMesh: () => new THREE.Group(),
      });
      throw new Error('Simulated extension failure');
    },
  };
  registry.install(brokenExt);
  const okBroken = await registry.activate('broken.ext');
  assert.equal(okBroken, false);
  assert.equal(registry.getExtensionStatus('broken.ext'), 'error');
  assert.equal(registry.getAllAssets().length, 0);

  // Valid custom JSON extension installs, activates, and placed project object survives disabling!
  const pkg: CustomExtensionPackage = {
    manifest: {
      id: 'custom.pack',
      name: 'Custom Pack',
      version: '1.0.0',
      apiVersion: NOVERA_EXTENSION_API_VERSION,
      author: 'Creator',
      description: 'Custom test pack',
      categories: ['Landmarks'],
      capabilities: ['assets'],
    },
    assets: [
      {
        id: 'monument',
        name: 'Monument',
        category: 'Landmarks',
        description: 'Test monument',
        footprint: { x: 2, y: 4, z: 2 },
        parts: [
          {
            kind: 'box',
            args: [2, 4, 2],
            position: { x: 0, y: 2, z: 0 },
            rotation: { x: 0, y: 0, z: 0 },
            scale: { x: 1, y: 1, z: 1 },
            color: '#ffffff',
            roughness: 0.5,
            metalness: 0.1,
          },
        ],
      },
    ],
  };

  registry.installCustomPackage(pkg);
  assert.equal(await registry.activate('custom.pack'), true);
  assert.equal(registry.getAllAssets().length, 1);

  // Place entity into WorldRuntime
  world.addEntity(
    makeTestEntity({
      id: 'placed_monument',
      assetId: 'custom.pack:monument',
      extensionId: 'custom.pack',
    }),
  );
  assert.equal(world.getEntityCount(), 1);

  // Update fails -> rolls back cleanly to working v1.0.0
  const rollbackRes = await registry.updateExtension({
    manifest: { ...pkg.manifest, version: '1.1.0' },
    activate: () => {
      throw new Error('Update crash');
    },
  });
  assert.equal(rollbackRes.ok, false);
  assert.equal(registry.getExtensionStatus('custom.pack'), 'active');
  assert.equal(registry.getAllAssets().length, 1);

  // Disable & uninstall extension -> asset template gone, but placed project entity remains!
  await registry.disable('custom.pack');
  assert.equal(registry.getAllAssets().length, 0);
  assert.equal(world.getEntityCount(), 1);
  assert.ok(world.getEntity('placed_monument'));

  await registry.uninstall('custom.pack');
  assert.equal(world.getEntityCount(), 1);
});

test('ProjectSchema preserves unknown fields and round-trips entities, transforms, and timeline', () => {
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

  // Simulate future schema unknown keys at both project & entity level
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

test('TimelineEngine evaluates interpolated keyframes deterministically', () => {
  let tl = createEmptyProjectDocument().timeline;
  tl = upsertKeyframe(tl, {
    targetType: 'entity',
    targetId: 'car_1',
    property: 'position.x',
    label: 'Car X',
    time: 0,
    value: 0,
    easing: 'linear',
  });
  tl = upsertKeyframe(tl, {
    targetType: 'entity',
    targetId: 'car_1',
    property: 'position.x',
    label: 'Car X',
    time: 4,
    value: 20,
    easing: 'linear',
  });

  const mid = evaluateTimeline(tl, 2);
  assert.equal(mid.entities.get('car_1')?.['position.x'], 10);
});
