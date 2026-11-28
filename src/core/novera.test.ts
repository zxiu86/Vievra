import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import type { NoveraViewport } from './runtime/NoveraViewport';
import { ExtensionManager } from '../extensions/ExtensionManager';
import {
  compileExtensionFiles,
  parseSingleJsFile,
  validateManifest,
} from '../extensions/ExtensionRunner';
import type { ExtensionManifest, StoredExtension } from '../extensions/ExtensionTypes';
import {
  createEmptyProjectDocument,
  createEmptyWorkspace,
  migrateAndNormalizeProject,
} from '../persistence/ProjectSchema';
import {
  buildWorkspaceTree,
  createWorkspaceFile,
  createWorkspaceFolder,
  deleteWorkspaceEntry,
  getEntryCandidateFiles,
  renameWorkspaceEntry,
  setWorkspaceEntryFile,
  updateWorkspaceFileContent,
} from '../world/workspaceLogic';
import { compileWorldWorkspace, WorldRuntimeManager } from '../world/WorldRunner';

function createHeadlessViewportStub() {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
  const renderer = {} as THREE.WebGLRenderer;
  const controls = {} as NoveraViewport['controls'];
  let activeTaggingExtensionId: string | null = null;

  scene.addEventListener('childadded', (event) => {
    if (activeTaggingExtensionId && !event.child.userData?.__noveraCoreHelper) {
      event.child.userData.__noveraExtensionId = activeTaggingExtensionId;
    }
  });

  const updates = new Map<
    string,
    { extensionId: string; fn: (dt: number, elapsed: number) => void; onError: (err: unknown) => void }
  >();

  const stub = {
    scene,
    camera,
    renderer,
    controls,
    setActiveTaggingExtension(id: string | null) {
      activeTaggingExtensionId = id;
    },
    getActiveTaggingExtension() {
      return activeTaggingExtensionId;
    },
    registerUpdate(
      extensionId: string,
      fn: (dt: number, elapsed: number) => void,
      onError: (err: unknown) => void,
    ) {
      const id = `${extensionId}_${Math.random().toString(36).slice(2, 7)}`;
      updates.set(id, { extensionId, fn, onError });
      return () => {
        updates.delete(id);
      };
    },
    removeUpdatesForExtension(extensionId: string) {
      for (const [k, v] of updates.entries()) {
        if (v.extensionId === extensionId) updates.delete(k);
      }
    },
    requestRender() {},
    tick(dt = 0.016, elapsed = 0.016) {
      for (const [id, entry] of Array.from(updates.entries())) {
        try {
          entry.fn(dt, elapsed);
        } catch (err) {
          updates.delete(id);
          entry.onError(err);
        }
      }
    },
    getUpdateCount() {
      return updates.size;
    },
  };

  return stub as unknown as NoveraViewport & {
    tick: (dt?: number, elapsed?: number) => void;
    getUpdateCount: () => number;
  };
}

test('ProjectSchema starts completely empty with grid disabled by default', () => {
  const doc = createEmptyProjectDocument('Test World');
  assert.equal(doc.sceneObjects.length, 0);
  assert.equal(doc.extensionStates.length, 0);
  assert.equal(doc.settings.showReferenceGrid, false);
  assert.equal(doc.sceneBackground, null);
  assert.equal(doc.sceneFog, null);

  const normalized = migrateAndNormalizeProject({
    ...doc,
    sceneObjects: [
      {
        uuid: 'obj-1',
        ownerExtensionId: 'ext.sample',
        json: { object: { uuid: 'obj-1', type: 'Group' } },
      },
    ],
  });
  assert.equal(normalized.sceneObjects.length, 1);
  assert.equal(normalized.settings.showReferenceGrid, false);
});

test('ExtensionRunner compiles multi-file JS + JSON modules and catches syntax errors', () => {
  const manifest: ExtensionManifest = {
    id: 'ext.multifile',
    name: 'Multi File',
    version: '1.0.0',
    author: 'Tester',
    description: 'Multi-file test',
    entry: 'index.js',
  };

  const now = Date.now();
  const compiled = compileExtensionFiles(manifest, {
    'index.js': {
      path: 'index.js',
      kind: 'js',
      updatedAt: now,
      content: `
        import { makeCube } from './helpers.js';
        import cfg from './config.json';
        export function activate({ THREE, scene }) {
          scene.add(makeCube(THREE, cfg.size));
        }
      `,
    },
    'helpers.js': {
      path: 'helpers.js',
      kind: 'js',
      updatedAt: now,
      content: `
        export function makeCube(THREE, size) {
          return new THREE.Mesh(
            new THREE.BoxGeometry(size, size, size),
            new THREE.MeshBasicMaterial({ color: 0xff0000 }),
          );
        }
      `,
    },
    'config.json': {
      path: 'config.json',
      kind: 'json',
      updatedAt: now,
      content: '{"size": 3}',
    },
  });

  assert.equal(compiled.ok, true);

  const broken = compileExtensionFiles(manifest, {
    'index.js': {
      path: 'index.js',
      kind: 'js',
      updatedAt: now,
      content: 'export function activate( {',
    },
  });
  assert.equal(broken.ok, false);
});

test('ExtensionRunner parses single JS file with @manifest comment and validates manifests', () => {
  const pkg = parseSingleJsFile(
    'tower.js',
    `// @manifest {"id":"ext.tower","name":"Tower","version":"1.2.0"}\nexport function activate({ THREE, scene }) {}`,
  );
  assert.equal(pkg.manifest.id, 'ext.tower');
  assert.equal(pkg.manifest.name, 'Tower');
  assert.equal(pkg.manifest.version, '1.2.0');
  assert.equal(pkg.manifest.entry, 'tower.js');

  assert.equal(validateManifest(pkg.manifest).valid, true);
  assert.equal(validateManifest({ id: 'bad id!', name: '' }).valid, false);
});

test('ExtensionManager isolates runtime errors, separates scene objects from lifecycle, and supports versions', async () => {
  const viewport = createHeadlessViewportStub();
  const manager = new ExtensionManager(viewport);

  const now = Date.now();
  const goodPkg: StoredExtension = {
    manifest: {
      id: 'ext.box',
      name: 'Box',
      version: '1.0.0',
      author: 'User',
      description: 'Adds a box',
      entry: 'index.js',
    },
    files: {
      'index.js': {
        path: 'index.js',
        kind: 'js',
        updatedAt: now,
        content: `
          export function activate({ THREE, scene, onUpdate }) {
            const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
            mesh.name = 'PersistBox';
            scene.add(mesh);
            onUpdate((dt) => { mesh.rotation.y += dt; });
          }
        `,
      },
    },
    versions: [],
    enabled: false,
    updatedAt: now,
  };

  assert.equal(manager.installOrReplace(goodPkg).ok, true);
  assert.equal((await manager.activate('ext.box')).ok, true);
  assert.equal(viewport.scene.children.length, 1);
  assert.equal(viewport.scene.children[0].userData.__noveraExtensionId, 'ext.box');
  assert.equal(viewport.getUpdateCount(), 1);

  // Disabling stops update loop without deleting scene objects unless onDispose does
  await manager.disable('ext.box');
  assert.equal(viewport.getUpdateCount(), 0);
  assert.equal(viewport.scene.children.length, 1);

  // Save v1.1.0 and switch back to v1.0.0
  const v2Files = structuredClone(goodPkg.files);
  v2Files['index.js'].content = `
    export function activate({ THREE, scene }) {
      const s = new THREE.Mesh(new THREE.SphereGeometry(1), new THREE.MeshBasicMaterial());
      s.name = 'SphereV2';
      scene.add(s);
    }
  `;
  const updRes = await manager.updateManifestAndFiles(
    'ext.box',
    { ...goodPkg.manifest, version: '1.1.0' },
    v2Files,
    { runAfter: true, saveVersion: true },
  );
  assert.equal(updRes.ok, true);
  assert.equal(manager.getExtension('ext.box')?.versions.length, 2);

  await manager.switchVersion('ext.box', '1.0.0');
  assert.equal(manager.getExtension('ext.box')?.manifest.version, '1.0.0');

  // Install a broken extension that throws during onUpdate — must isolate without breaking ext.box
  const badPkg: StoredExtension = {
    manifest: {
      id: 'ext.crash',
      name: 'Crash',
      version: '1.0.0',
      author: 'User',
      description: 'Throws on update',
      entry: 'index.js',
    },
    files: {
      'index.js': {
        path: 'index.js',
        kind: 'js',
        updatedAt: now,
        content: `
          export function activate({ onUpdate }) {
            onUpdate(() => { throw new Error('boom in frame'); });
          }
        `,
      },
    },
    versions: [],
    enabled: false,
    updatedAt: now,
  };

  manager.installOrReplace(badPkg);
  await manager.activate('ext.crash');
  viewport.tick(0.016, 0.016);

  assert.equal(manager.getExtension('ext.crash')?.status, 'error');
  assert.match(manager.getExtension('ext.crash')?.errorMessage ?? '', /boom in frame/);
  assert.equal(manager.getExtension('ext.box')?.status, 'active');
});

import {
  AdaptiveResolutionController,
  PerformanceMonitor,
} from './runtime/PerformanceMonitor';
import { SpatialOptimizer } from './runtime/SpatialOptimizer';
import {
  computeVirtualWindow,
  getCursorLineCol,
  getLineSlice,
  indexDocumentLines,
  tokenizeCodeLine,
} from '../ui/codeEditorEngine';

test('AdaptiveResolutionController resists single spikes and adapts on sustained pressure', () => {
  const ctrl = new AdaptiveResolutionController(2.0, {
    minPixelRatio: 0.75,
    maxPixelRatio: 2.0,
    downgradeThresholdMs: 24,
    upgradeThresholdMs: 13.5,
    downgradeFramesRequired: 4,
    upgradeFramesRequired: 5,
    cooldownFrames: 2,
  });

  assert.equal(ctrl.getPixelRatio(), 2.0);
  // Single spike or tab-pause > 250ms must not downgrade
  assert.equal(ctrl.recordFrame(300), null);
  assert.equal(ctrl.recordFrame(30), null);
  assert.equal(ctrl.recordFrame(16), null);
  assert.equal(ctrl.getPixelRatio(), 2.0);

  // Sustained slow frames trigger step-down
  let changed: number | null = null;
  for (let i = 0; i < 6; i++) {
    const res = ctrl.recordFrame(28);
    if (res !== null) changed = res;
  }
  assert.ok(changed !== null && changed < 2.0);

  // Sustained fast frames recover after cooldown
  let recovered: number | null = null;
  for (let i = 0; i < 10; i++) {
    const res = ctrl.recordFrame(10);
    if (res !== null) recovered = res;
  }
  assert.equal(recovered, 2.0);
});

test('PerformanceMonitor classifies bottlenecks accurately without fabricated GPU metrics', () => {
  const mon = new PerformanceMonitor(false, false, 1.5);
  assert.equal(mon.getDiagnostics().bottleneck, 'idle');

  for (let i = 0; i < 10; i++) {
    mon.recordFrame({
      nowMs: 1000 + i * 16,
      cpuWorkMs: 2.1,
      renderSubmitMs: 1.8,
      drawCalls: 42,
      triangles: 12000,
      lines: 0,
      points: 0,
      geometries: 5,
      textures: 2,
      programs: 3,
      instancedProxies: 2,
      batchedProxies: 1,
      batchedSourceMeshes: 50,
      culledGroups: 0,
      shadowMapSkipped: true,
      continuous: true,
    });
  }

  const diag = mon.getDiagnostics();
  assert.equal(diag.bottleneck, 'balanced');
  assert.equal(diag.drawCalls, 42);
  assert.equal(diag.shadowMapSkipped, true);
  assert.ok(diag.fps >= 55 && diag.fps <= 65);
});

test('SpatialOptimizer batches static meshes non-destructively and excludes dynamic mutations', () => {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
  camera.position.set(0, 10, 30);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();

  const opt = new SpatialOptimizer(scene);

  // 10 identical static meshes -> InstancedMesh proxy
  const sharedGeo = new THREE.BoxGeometry(1, 1, 1);
  const sharedMat = new THREE.MeshStandardMaterial({ color: 0x3b82f6 });
  const identicalMeshes: THREE.Mesh[] = [];
  for (let i = 0; i < 10; i++) {
    const m = new THREE.Mesh(sharedGeo, sharedMat);
    m.position.set(i * 2, 0, 0);
    scene.add(m);
    identicalMeshes.push(m);
  }

  // 8 distinct geometries sharing a material -> BatchedMesh proxy
  const batchMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8 });
  const distinctMeshes: THREE.Mesh[] = [];
  for (let i = 0; i < 8; i++) {
    const g = new THREE.BoxGeometry(1 + i * 0.1, 2, 1);
    const m = new THREE.Mesh(g, batchMat);
    m.position.set(i * 2, 0, 4);
    scene.add(m);
    distinctMeshes.push(m);
  }

  opt.rebuild();
  const stats = opt.getStats();
  assert.equal(stats.instancedProxies, 1);
  assert.equal(stats.batchedProxies, 1);
  assert.equal(stats.batchedSourceMeshes, 18);

  // During preRender, source meshes are temporarily hidden while proxy renders; postRender restores them
  opt.preRender(camera, true, true);
  assert.equal(identicalMeshes[0].visible, false);
  opt.postRender();
  assert.equal(identicalMeshes[0].visible, true);
  assert.equal(distinctMeshes[0].visible, true);

  // If a source mesh moves dynamically, preRender detects mutation and leaves it visible (unbatched)
  identicalMeshes[0].position.x += 5;
  identicalMeshes[0].updateMatrixWorld();
  opt.preRender(camera, true, true);
  assert.equal(identicalMeshes[0].visible, true);
  opt.postRender();

  opt.dispose();
});

test('codeEditorEngine indexes 5,000 lines cleanly, slices virtual windows, and avoids font-metric shifts', () => {
  const lines = Array.from(
    { length: 5000 },
    (_, i) => `export const item_${i} = new THREE.Mesh(geo, mat); // line ${i + 1}`,
  );
  const text = lines.join('\n');

  const idx = indexDocumentLines(text);
  assert.equal(idx.lineCount, 5000);
  assert.equal(getLineSlice(text, idx, 0), lines[0]);
  assert.equal(getLineSlice(text, idx, 4999), lines[4999]);

  const win = computeVirtualWindow(idx.lineCount, 2000, 400, 20, 10);
  assert.equal(win.startLine, 90);
  assert.equal(win.endLine, 131);
  assert.equal(win.offsetY, 1800);

  const cursor = getCursorLineCol(idx, idx.starts[4999] + 6);
  assert.deepEqual(cursor, { line: 5000, col: 7 });

  const tokens = tokenizeCodeLine(lines[0], 'js');
  assert.ok(tokens.length > 3);
  for (const tok of tokens) {
    assert.equal(tok.className.includes('font-'), false);
    assert.equal(tok.className.includes('italic'), false);
  }

  // Huge single line must short-circuit safely without regex freezing
  const hugeLine = 'a'.repeat(5000);
  const hugeTokens = tokenizeCodeLine(hugeLine, 'js');
  assert.equal(hugeTokens.length, 1);
});

test('workspaceLogic supports arbitrary folders, files, rename, delete, tree sorting, and entry tracking', () => {
  let ws = createEmptyWorkspace();
  assert.equal(ws.entryFile, null);

  // User creates arbitrary folders and nested files with no forced structure
  const f1 = createWorkspaceFolder(ws, 'my-district/towers');
  assert.equal(f1.ok, true);
  if (!f1.ok) return;
  ws = f1.workspace;
  assert.equal(ws.entries['my-district']?.type, 'folder');
  assert.equal(ws.entries['my-district/towers']?.type, 'folder');

  const mainRes = createWorkspaceFile(ws, 'main.js', { content: '// entry' });
  assert.equal(mainRes.ok, true);
  if (!mainRes.ok) return;
  ws = mainRes.workspace;
  assert.equal(ws.entryFile, 'main.js');

  const helperRes = createWorkspaceFile(ws, 'my-district/towers/spire.js', {
    content: 'export const h = 12;',
  });
  assert.equal(helperRes.ok, true);
  if (!helperRes.ok) return;
  ws = helperRes.workspace;

  const texRes = createWorkspaceFile(ws, 'textures/brick.png', {
    content: 'data:image/png;base64,iVBORw0KGgo=',
    encoding: 'dataUrl',
    mimeType: 'image/png',
    size: 16,
  });
  assert.equal(texRes.ok, true);
  if (!texRes.ok) return;
  ws = texRes.workspace;

  // Set custom entry file inside folder, then rename the folder and verify entryFile follows automatically
  ws = setWorkspaceEntryFile(ws, 'my-district/towers/spire.js');
  assert.equal(ws.entryFile, 'my-district/towers/spire.js');

  const renamedFolder = renameWorkspaceEntry(ws, 'my-district', 'downtown');
  assert.equal(renamedFolder.ok, true);
  if (!renamedFolder.ok) return;
  ws = renamedFolder.workspace;
  assert.equal(ws.entries['my-district'], undefined);
  assert.equal(ws.entries['downtown/towers/spire.js']?.type, 'file');
  assert.equal(ws.entryFile, 'downtown/towers/spire.js');

  // Cannot move folder into itself
  const invalidMove = renameWorkspaceEntry(ws, 'downtown', 'downtown/nested');
  assert.equal(invalidMove.ok, false);

  // Tree builds folders first, sorted cleanly
  const tree = buildWorkspaceTree(ws.entries);
  assert.equal(tree[0].name, 'downtown');
  assert.equal(tree[1].name, 'textures');
  assert.equal(tree[2].name, 'main.js');

  assert.deepEqual(getEntryCandidateFiles(ws), ['downtown/towers/spire.js', 'main.js']);

  // Deleting folder removes descendants and clears entryFile if inside
  ws = deleteWorkspaceEntry(ws, 'downtown');
  assert.equal(ws.entries['downtown/towers/spire.js'], undefined);
  assert.equal(ws.entryFile, null);
  assert.equal(ws.entries['main.js']?.type, 'file');
});

test('WorldRunner compiles entry scripts with relative JS/JSON/Three imports and isolates runtime from extensions', async () => {
  const viewport = createHeadlessViewportStub();
  const worldRuntime = new WorldRuntimeManager(viewport);
  const extManager = new ExtensionManager(viewport);

  let ws = createEmptyWorkspace();
  ws = createWorkspaceFile(ws, 'config/city.json', { content: '{"height": 9}' }).ok
    ? (createWorkspaceFile(ws, 'config/city.json', { content: '{"height": 9}' }) as { ok: true; workspace: typeof ws }).workspace
    : ws;
  const partRes = createWorkspaceFile(ws, 'parts/tower.js', {
    content: `
      import * as THREE from 'three';
      import cfg from '../config/city.json';
      export function createTower() {
        const mesh = new THREE.Mesh(
          new THREE.BoxGeometry(1, cfg.height, 1),
          new THREE.MeshStandardMaterial({ color: 0xffffff })
        );
        mesh.name = 'WorldTower';
        return mesh;
      }
    `,
  });
  assert.equal(partRes.ok, true);
  if (!partRes.ok) return;
  ws = partRes.workspace;

  const entryRes = createWorkspaceFile(ws, 'boot.mjs', {
    content: `
      import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
      import { createTower } from './parts/tower.js';
      export function activate({ scene, onUpdate }) {
        if (typeof GLTFLoader !== 'function') throw new Error('Missing GLTFLoader');
        const tower = createTower();
        scene.add(tower);
        onUpdate((dt) => {
          tower.rotation.y += dt;
        });
      }
    `,
  });
  assert.equal(entryRes.ok, true);
  if (!entryRes.ok) return;
  ws = setWorkspaceEntryFile(entryRes.workspace, 'boot.mjs');

  const compiled = compileWorldWorkspace(ws);
  assert.equal(compiled.ok, true);

  // Also activate an independent extension in the same viewport
  extManager.installOrReplace({
    manifest: {
      id: 'ext.beacon',
      name: 'Beacon',
      version: '1.0.0',
      author: 'User',
      description: 'Independent extension',
      entry: 'index.js',
    },
    files: {
      'index.js': {
        path: 'index.js',
        kind: 'js',
        updatedAt: Date.now(),
        content: `
          export function activate({ THREE, scene }) {
            const beacon = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
            beacon.name = 'ExtBeacon';
            scene.add(beacon);
          }
        `,
      },
    },
    versions: [],
    enabled: false,
    updatedAt: Date.now(),
  });
  await extManager.activate('ext.beacon');

  const runRes = await worldRuntime.run(ws);
  assert.equal(runRes.ok, true);
  assert.equal(worldRuntime.getState().status, 'running');
  assert.equal(viewport.scene.children.some((c) => c.name === 'WorldTower'), true);
  assert.equal(viewport.scene.children.some((c) => c.name === 'ExtBeacon'), true);

  // Removing extension leaves world files and world-created objects completely untouched
  await extManager.remove('ext.beacon');
  assert.equal(ws.entries['boot.mjs']?.type, 'file');
  assert.equal(viewport.scene.children.some((c) => c.name === 'WorldTower'), true);

  // Updating world script and re-running cleans up previous world run without duplicating WorldTower
  ws = updateWorkspaceFileContent(
    ws,
    'config/city.json',
    '{"height": 15}',
  );
  const reloadRes = await worldRuntime.run(ws);
  assert.equal(reloadRes.ok, true);
  const towers = viewport.scene.children.filter((c) => c.name === 'WorldTower');
  assert.equal(towers.length, 1);

  await worldRuntime.stop();
  assert.equal(viewport.scene.children.filter((c) => c.name === 'WorldTower').length, 0);
});

test('ProjectSchema preserves world workspace folders, binary assets, entry file, and connected extension versions', () => {
  const doc = createEmptyProjectDocument('Harbor City');
  let ws = doc.workspace;
  const f1 = createWorkspaceFile(ws, 'scripts/harbor.js', {
    content: 'export function activate() {}',
    autoSelectEntry: true,
  });
  assert.equal(f1.ok, true);
  if (!f1.ok) return;
  ws = f1.workspace;

  const f2 = createWorkspaceFile(ws, 'models/ship.glb', {
    content: 'data:model/gltf-binary;base64,Z2xURg==',
    encoding: 'dataUrl',
    mimeType: 'model/gltf-binary',
    size: 4,
  });
  assert.equal(f2.ok, true);
  if (!f2.ok) return;
  ws = f2.workspace;

  doc.workspace = ws;
  doc.extensionStates = [{ id: 'ext.lighting', version: '2.1.0', enabled: true }];

  const roundTrip = migrateAndNormalizeProject(JSON.parse(JSON.stringify(doc)));
  assert.equal(roundTrip.workspace.entryFile, 'scripts/harbor.js');
  assert.equal(roundTrip.workspace.entries['scripts']?.type, 'folder');
  assert.equal(roundTrip.workspace.entries['models/ship.glb']?.encoding, 'dataUrl');
  assert.equal(roundTrip.workspace.entries['models/ship.glb']?.content, 'data:model/gltf-binary;base64,Z2xURg==');
  assert.deepEqual(roundTrip.extensionStates, [
    { id: 'ext.lighting', version: '2.1.0', enabled: true },
  ]);
});

import { AssetResourceCache, decodeBase64DataUrlSync } from './runtime/AssetResourceCache';
import { InitializationScheduler } from './runtime/InitializationScheduler';

test('InitializationScheduler handles fast path, priority ordering, time-slicing, and cancellation', async () => {
  const scheduler = new InitializationScheduler({ sliceBudgetMs: 2 });

  // Fast path completes synchronously with zero delay for small lists
  const fastOut: number[] = [];
  const fastOk = await scheduler.processInBatches(
    [1, 2, 3],
    (n) => fastOut.push(n * 2),
    { fastThreshold: 10 },
  );
  assert.equal(fastOk, true);
  assert.deepEqual(fastOut, [2, 4, 6]);

  // Priority ordering: high -> normal -> low
  const order: string[] = [];
  const pLow = scheduler.schedule(() => {
    order.push('low');
  }, { priority: 'low' });
  const pHigh = scheduler.schedule(() => {
    order.push('high');
  }, { priority: 'high' });
  const pNormal = scheduler.schedule(() => {
    order.push('normal');
  }, { priority: 'normal' });
  await Promise.all([pLow, pHigh, pNormal]);
  assert.deepEqual(order, ['high', 'normal', 'low']);

  // Cancellation aborts pending tasks cleanly via generation advance
  let cancelledRan = false;
  const pDropped = scheduler.schedule(() => {
    cancelledRan = true;
  });
  scheduler.cancelPending();
  await pDropped;
  assert.equal(cancelledRan, false);

  scheduler.dispose();
});

test('AssetResourceCache decodes base64 assets, hits cache across runs, and evicts stale entries', async () => {
  const decoded = decodeBase64DataUrlSync('data:model/gltf-binary;base64,Z2xURg==');
  assert.ok(decoded);
  assert.equal(decoded.mimeType, 'model/gltf-binary');
  assert.equal(new TextDecoder().decode(decoded.bytes), 'glTF');

  const cache = new AssetResourceCache();
  let ws = createEmptyWorkspace();
  const addRes = createWorkspaceFile(ws, 'models/box.glb', {
    content: 'data:model/gltf-binary;base64,Z2xURg==',
    encoding: 'dataUrl',
    mimeType: 'model/gltf-binary',
    size: 4,
  });
  assert.equal(addRes.ok, true);
  if (!addRes.ok) return;
  ws = addRes.workspace;

  const first = await cache.prepareWorkspaceAssets(ws);
  assert.equal(first.cacheMisses, 1);
  assert.equal(first.cacheHits, 0);
  assert.ok(first.assetUrlMap['models/box.glb']);

  // Second prepare with unchanged workspace must hit cache without re-decoding
  const second = await cache.prepareWorkspaceAssets(ws);
  assert.equal(second.cacheMisses, 0);
  assert.equal(second.cacheHits, 1);
  assert.equal(second.assetUrlMap['models/box.glb'], first.assetUrlMap['models/box.glb']);

  // Modifying asset invalidates and re-prepares; deleting evicts from cache
  ws = updateWorkspaceFileContent(ws, 'models/box.glb', 'data:model/gltf-binary;base64,Z2xURjI=');
  const third = await cache.prepareWorkspaceAssets(ws);
  assert.equal(third.cacheMisses, 1);

  ws = deleteWorkspaceEntry(ws, 'models/box.glb');
  await cache.prepareWorkspaceAssets(ws);
  assert.equal(cache.getStats().cachedAssets, 0);

  cache.dispose();
});

test('SpatialOptimizer rebuildIncremental preserves THREE.LOD children and performs sub-pixel culling', async () => {
  const scheduler = new InitializationScheduler({ sliceBudgetMs: 3 });
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 5000);
  camera.position.set(0, 0, 100);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();

  const opt = new SpatialOptimizer(scene, scheduler);

  // Create 100 identical static meshes (triggers incremental time-sliced path >= 80)
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const mat = new THREE.MeshBasicMaterial({ color: 0x22c55e });
  for (let i = 0; i < 100; i++) {
    const m = new THREE.Mesh(geo, mat);
    m.position.set((i % 10) * 2, 0, Math.floor(i / 10) * 2);
    scene.add(m);
  }

  // Add a THREE.LOD node whose detail meshes must NEVER be merged into static batches
  const lod = new THREE.LOD();
  const lodMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b });
  for (let i = 0; i < 6; i++) {
    lod.addLevel(new THREE.Mesh(geo, lodMat), i * 25);
  }
  scene.add(lod);

  // Add a tiny distant group (4 meshes inside a unit cluster far away) for sub-pixel culling
  const tinyGroup = new THREE.Group();
  tinyGroup.position.set(0, 0, -2500);
  const tinyGeo = new THREE.BoxGeometry(0.1, 0.1, 0.1);
  const tinyMatA = new THREE.MeshBasicMaterial({ color: 0xf59e0b });
  const tinyMatB = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
  for (let i = 0; i < 4; i++) {
    const tm = new THREE.Mesh(tinyGeo, i < 2 ? tinyMatA : tinyMatB);
    tm.position.set(i * 0.05, 0, 0);
    tinyGroup.add(tm);
  }
  scene.add(tinyGroup);

  await opt.rebuildIncremental();
  const stats = opt.getStats();
  assert.equal(stats.lodCount, 1);
  assert.equal(stats.instancedProxies, 1);
  assert.equal(stats.batchedSourceMeshes, 100);

  // Tiny distant group is sub-pixel (< 0.45px radius at z=-2500) so preRender culls it and postRender restores it
  opt.preRender(camera, true, true, 720);
  assert.equal(tinyGroup.visible, false);
  assert.ok(opt.getStats().culledGroups >= 1);
  opt.postRender();
  assert.equal(tinyGroup.visible, true);

  opt.dispose();
  scheduler.dispose();
});

test('PerformanceMonitor starts at 0 FPS before frames arrive and tracks startup timings', () => {
  const mon = new PerformanceMonitor(false, false, 1);
  assert.equal(mon.getDiagnostics().fps, 0);
  mon.setStartupMetrics({
    worldInitMs: 14.5,
    assetPrepMs: 3.2,
    activeObjects: 120,
    gpuMemoryEstimateBytes: 2_097_152,
    schedulerPendingTasks: 0,
  });
  const diag = mon.getDiagnostics();
  assert.equal(diag.worldInitMs, 14.5);
  assert.equal(diag.assetPrepMs, 3.2);
  assert.equal(diag.activeObjects, 120);
  assert.equal(diag.gpuMemoryEstimateBytes, 2_097_152);
  assert.equal(diag.schedulerPendingTasks, 0);
});

test('SpatialOptimizer consolidates 1,200 static city meshes into minimal draw-call proxies', () => {
  const scene = new THREE.Scene();
  const blockGeos = [
    new THREE.BoxGeometry(2, 6, 2),
    new THREE.BoxGeometry(3, 12, 3),
    new THREE.BoxGeometry(4, 20, 4),
  ];
  const blockMats = [
    new THREE.MeshStandardMaterial({ color: 0x334155 }),
    new THREE.MeshStandardMaterial({ color: 0x475569 }),
  ];
  for (let i = 0; i < 1200; i++) {
    const m = new THREE.Mesh(blockGeos[i % blockGeos.length], blockMats[i % blockMats.length]);
    const gx = (i % 40) - 20;
    const gz = Math.floor(i / 40) - 15;
    m.position.set(gx * 3, 2, gz * 3);
    scene.add(m);
  }
  optRebuildVerify(scene);
});

function optRebuildVerify(scene: THREE.Scene) {
  const opt = new SpatialOptimizer(scene);
  opt.rebuild();
  const stats = opt.getStats();
  assert.equal(stats.batchedSourceMeshes, 1200);
  assert.ok(
    stats.instancedProxies + stats.batchedProxies <= 12,
    `Expected <= 12 consolidated proxies, got ${stats.instancedProxies + stats.batchedProxies}`,
  );
  opt.dispose();
}

test('WorldRunner executes native ES module graphs: top-level side effects, spaces, multiline, re-exports, dynamic import, cycles, and cache invalidation', async () => {
  const viewport = createHeadlessViewportStub();
  const worldRuntime = new WorldRuntimeManager(viewport);

  let ws = createEmptyWorkspace();
  const add = (path: string, content: string) => {
    const r = createWorkspaceFile(ws, path, { content });
    assert.equal(r.ok, true, `Failed creating ${path}`);
    if (r.ok) ws = r.workspace;
  };

  // Top-level execution without activate()
  add(
    'lights/sun light.js',
    `
    import * as THREE from 'three';
    // Fake comment: import { nope } from './nope.js';
    const fakeStr = "export default nothing;";
    const sun = new THREE.DirectionalLight(0xffffff, 2);
    sun.name = 'SunFromTopLevel';
    scene.add(sun);
    export const label = fakeStr.length > 0 ? 'sun-ready' : 'bad';
  `,
  );

  // Re-export barrel
  add(
    'my district/barrel.js',
    `
    export {
      makeTower,
      default as districtDefault
    } from './tower builder.js';
    export * from './constants.js';
  `,
  );

  add('my district/constants.js', `export const TOWER_SCALE = 3;`);

  add(
    'my district/tower builder.js',
    `
    import { Mesh, BoxGeometry, MeshBasicMaterial } from 'three';
    export function makeTower(h) {
      const m = new Mesh(new BoxGeometry(1, h, 1), new MeshBasicMaterial({ color: 0x00ff00 }));
      m.name = 'BarrelTower';
      return m;
    }
    export default 'DistrictOK';
  `,
  );

  // Dynamic import target
  add(
    'env/sky dome.js',
    `
    export function attachSky(sc, THREEObj) {
      const sky = new THREEObj.Mesh(new THREEObj.BoxGeometry(1, 1, 1));
      sky.name = 'DynamicSky';
      sc.add(sky);
    }
  `,
  );

  // Circular dependency pair with live bindings
  add(
    'cycle/a.js',
    `
    import { pingB } from './b.js';
    export function pingA() { return 'A'; }
    export const cycleResult = pingB();
  `,
  );
  add(
    'cycle/b.js',
    `
    import { pingA } from './a.js';
    export function pingB() { return pingA() + '->B'; }
  `,
  );

  add(
    'main.js',
    `
    import './lights/sun light.js';
    import {
      makeTower,
      districtDefault,
      TOWER_SCALE
    } from './my district/barrel.js';
    import { cycleResult } from './cycle/a.js';

    export async function activate({ THREE: ctxTHREE, scene }) {
      if (districtDefault !== 'DistrictOK') throw new Error('Bad default re-export');
      if (cycleResult !== 'A->B') throw new Error('Bad circular live binding: ' + cycleResult);
      const t = makeTower(TOWER_SCALE);
      if (!(t instanceof ctxTHREE.Mesh)) throw new Error('Duplicate THREE instance detected');
      scene.add(t);
      const envMod = await import('./env/sky dome.js');
      envMod.attachSky(scene, ctxTHREE);
    }
  `,
  );

  ws = setWorkspaceEntryFile(ws, 'main.js');

  const run1 = await worldRuntime.run(ws);
  assert.equal(run1.ok, true, run1.error);
  assert.equal(viewport.scene.children.some((c) => c.name === 'SunFromTopLevel'), true);
  assert.equal(viewport.scene.children.some((c) => c.name === 'BarrelTower'), true);
  assert.equal(viewport.scene.children.some((c) => c.name === 'DynamicSky'), true);

  // Edit imported dependency without touching main.js and re-run -> fresh execution without stale cache
  ws = updateWorkspaceFileContent(
    ws,
    'my district/constants.js',
    `export const TOWER_SCALE = 9;`,
  );
  const run2 = await worldRuntime.run(ws);
  assert.equal(run2.ok, true, run2.error);
  const towers = viewport.scene.children.filter((c) => c.name === 'BarrelTower') as THREE.Mesh[];
  assert.equal(towers.length, 1);
  assert.equal((towers[0].geometry as THREE.BoxGeometry).parameters.height, 9);

  await worldRuntime.stop();
  assert.equal(viewport.scene.children.length, 0);
});

test('WorldRunner reports clear stage/file/line/parent errors and cancels superseded concurrent runs', async () => {
  const viewport = createHeadlessViewportStub();
  const worldRuntime = new WorldRuntimeManager(viewport);

  let badWs = createEmptyWorkspace();
  badWs = (createWorkspaceFile(badWs, 'main.js', {
    content: `import './sub/helper.js';`,
  }) as { ok: true; workspace: typeof badWs }).workspace;
  badWs = (createWorkspaceFile(badWs, 'sub/helper.js', {
    content: `// line 1\nimport './missing_dep.js';`,
  }) as { ok: true; workspace: typeof badWs }).workspace;
  badWs = setWorkspaceEntryFile(badWs, 'main.js');

  const missingRes = await worldRuntime.run(badWs);
  assert.equal(missingRes.ok, false);
  assert.match(missingRes.error ?? '', /Resolving/i);
  assert.match(missingRes.error ?? '', /missing_dep\.js/);
  assert.match(missingRes.error ?? '', /sub\/helper\.js/);

  // Concurrent Run guard: launching two runs back-to-back keeps ONLY the second world cleanly
  let wsA = createEmptyWorkspace();
  wsA = (createWorkspaceFile(wsA, 'main.js', {
    content: `const m = new THREE.Mesh(new THREE.BoxGeometry()); m.name = 'WorldA'; scene.add(m);`,
  }) as { ok: true; workspace: typeof wsA }).workspace;
  wsA = setWorkspaceEntryFile(wsA, 'main.js');

  let wsB = createEmptyWorkspace();
  wsB = (createWorkspaceFile(wsB, 'main.js', {
    content: `const m = new THREE.Mesh(new THREE.BoxGeometry()); m.name = 'WorldB'; scene.add(m);`,
  }) as { ok: true; workspace: typeof wsB }).workspace;
  wsB = setWorkspaceEntryFile(wsB, 'main.js');

  const [resA, resB] = await Promise.all([worldRuntime.run(wsA), worldRuntime.run(wsB)]);
  assert.equal(resA.ok, false);
  assert.equal(resB.ok, true);
  assert.equal(viewport.scene.children.some((c) => c.name === 'WorldA'), false);
  assert.equal(viewport.scene.children.some((c) => c.name === 'WorldB'), true);

  await worldRuntime.stop();
});

test('SpatialOptimizer enforces eligibility exclusions, ancestor visibility, CullableGroup child movement, and shadow target tracking', () => {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 2000);
  camera.position.set(0, 10, 30);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();

  let rebuildCallbacks = 0;
  const opt = new SpatialOptimizer(scene, null, () => {
    rebuildCallbacks++;
  });

  // 1. Negative scale, custom onBeforeCompile, ShaderMaterial, frustumCulled=false, drawRange, groups must NOT batch
  const baseGeo = new THREE.BoxGeometry(1, 1, 1);
  const sharedMat = new THREE.MeshStandardMaterial({ color: 0x64748b });
  for (let i = 0; i < 6; i++) {
    const neg = new THREE.Mesh(baseGeo, sharedMat);
    neg.scale.set(-1, 1, 1);
    neg.position.set(i, 0, 0);
    scene.add(neg);

    const noCull = new THREE.Mesh(baseGeo, sharedMat);
    noCull.frustumCulled = false;
    noCull.position.set(i, 2, 0);
    scene.add(noCull);
  }

  const customCompileMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8 });
  customCompileMat.onBeforeCompile = () => {};
  const shaderMat = new THREE.ShaderMaterial();
  const drawRangeGeo = new THREE.BoxGeometry(1, 1, 1);
  drawRangeGeo.setDrawRange(0, 12);
  const morphGeo = new THREE.BoxGeometry(1, 1, 1);
  morphGeo.morphAttributes.position = [morphGeo.attributes.position.clone()];

  for (let i = 0; i < 6; i++) {
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(1 + i * 0.1, 1, 1), customCompileMat));
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(1 + i * 0.1, 1, 1), shaderMat));
    scene.add(new THREE.Mesh(drawRangeGeo, sharedMat));
    scene.add(new THREE.Mesh(morphGeo, sharedMat));
  }

  opt.scheduleRebuild(0);
  assert.equal(rebuildCallbacks, 1);
  assert.equal(opt.getStats().batchedSourceMeshes, 0);

  // 2. Mixed geometries eligible for BatchedMesh disable sortObjects & perObjectFrustumCulled
  const batchGroup = new THREE.Group();
  const eligibleMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8 });
  const batchMeshes: THREE.Mesh[] = [];
  for (let i = 0; i < 6; i++) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(1 + i * 0.1, 1, 1), eligibleMat);
    m.position.set(i * 2, 0, 0);
    batchGroup.add(m);
    batchMeshes.push(m);
  }
  scene.add(batchGroup);

  // Separate layer meshes must not mix into the same batch
  const layerMat = new THREE.MeshStandardMaterial({ color: 0xf43f5e });
  for (let i = 0; i < 6; i++) {
    const m = new THREE.Mesh(baseGeo, layerMat);
    m.layers.set(i < 3 ? 0 : 1);
    m.position.set(i * 2, 0, 5);
    scene.add(m);
  }

  // Group with 4 distinct-material meshes far off-frustum, whose child moves into frustum locally
  const farGroup = new THREE.Group();
  farGroup.position.set(1000, 0, 0);
  const farMeshes: THREE.Mesh[] = [];
  for (let i = 0; i < 4; i++) {
    const m = new THREE.Mesh(baseGeo, new THREE.MeshBasicMaterial({ color: 0x10b981 + i }));
    m.position.set(i, 0, 0);
    farGroup.add(m);
    farMeshes.push(m);
  }
  scene.add(farGroup);

  // Shadow light + target tracking
  const sun = new THREE.DirectionalLight(0xffffff, 1);
  sun.castShadow = true;
  sun.position.set(10, 20, 10);
  sun.target.position.set(0, 0, 0);
  scene.add(sun);
  scene.add(sun.target);

  opt.rebuild();
  assert.equal(opt.getStats().batchedProxies, 1);
  assert.equal(opt.getStats().batchedSourceMeshes, 6);

  const proxyGroup = scene.children.find((c) => c.name === '__NoveraSpatialProxyGroup') as THREE.Group;
  const batchedProxy = proxyGroup.children.find(
    (c) => (c as THREE.BatchedMesh).isBatchedMesh,
  ) as THREE.BatchedMesh;
  assert.ok(batchedProxy);
  assert.equal(batchedProxy.sortObjects, false);
  assert.equal(batchedProxy.perObjectFrustumCulled, false);

  // Moving DirectionalLight.target must flag shadow update
  assert.equal(opt.hasWatchedShadowCastersChanged(), false);
  sun.target.position.set(5, 0, -5);
  scene.updateMatrixWorld();
  assert.equal(opt.hasWatchedShadowCastersChanged(), true);
  assert.equal(opt.hasWatchedShadowCastersChanged(), false);

  // Far offscreen group IS culled when untouched
  opt.preRender(camera, true, true, 720);
  assert.equal(farGroup.visible, false);
  opt.postRender();
  assert.equal(farGroup.visible, true);

  // If a child inside farGroup moves into view locally, preRender must NOT cull farGroup with stale bounds
  farMeshes[0].position.set(-1000, 0, 0);
  scene.updateMatrixWorld();
  opt.preRender(camera, true, true, 720);
  assert.equal(farGroup.visible, true);
  opt.postRender();

  // Hiding ancestor batchGroup must invalidate the batch proxy instead of keeping hidden meshes rendered
  batchGroup.visible = false;
  opt.preRender(camera, true, true, 720);
  assert.equal(batchedProxy.visible, false);
  opt.postRender();

  opt.dispose();
});

test('AdaptiveResolutionController updates levels cleanly when setMaxPixelRatio changes', () => {
  const ctrl = new AdaptiveResolutionController(2.0, {
    minPixelRatio: 0.75,
    maxPixelRatio: 2.0,
  });
  assert.equal(ctrl.getPixelRatio(), 2.0);
  const clamped = ctrl.setMaxPixelRatio(1.25);
  assert.equal(clamped, 1.25);
  assert.equal(ctrl.getPixelRatio(), 1.25);
  assert.equal(ctrl.setMaxPixelRatio(1.25), null);
});

test('ExtensionRunner & ExtensionManager support genuine THREE aliases, full addons, destructuring, class defaults, index.js subfolders, import.meta, top-level await, and dynamic import()', async () => {
  const viewport = createHeadlessViewportStub();
  const manager = new ExtensionManager(viewport);
  const now = Date.now();

  const shaderText = `
    // Comment with export default and import foo from './fake.js';
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `;

  const syncCompiled = compileExtensionFiles(
    {
      id: 'ext.sync-check',
      name: 'Sync Check',
      version: '1.0.0',
      author: 'Tester',
      description: 'Verifies span-based CJS transform',
      entry: 'index.js',
    },
    {
      'index.js': {
        path: 'index.js',
        kind: 'js',
        updatedAt: now,
        content: `
          import CustomThree, { MeshPhysicalMaterial } from 'three';
          import { type, value as renamedVal } from './utils';
          import { labelFromTemplate } from './utils/strings.js';
          export const { fov = camera.fov, nested: { speed } = { speed: 2 } } = { };
          export function activate({ THREE, scene }) {
            if (CustomThree !== THREE) throw new Error('THREE alias mismatch');
            if (type !== 'sensor' || renamedVal !== 42) throw new Error('Bad subfolder/type import');
            if (!labelFromTemplate.includes('export default ')) throw new Error('Template literal corrupted');
            const m = new CustomThree.Mesh(
              new CustomThree.BoxGeometry(1, 1, 1),
              new MeshPhysicalMaterial({ color: 0x22d3ee, clearcoat: 0.8 }),
            );
            m.name = 'SyncExtMesh_' + speed;
            scene.add(m);
          }
        `,
      },
      'utils/index.js': {
        path: 'utils/index.js',
        kind: 'js',
        updatedAt: now,
        content: `
          const type = 'sensor';
          const value = 42;
          export { type, value };
        `,
      },
      'utils/strings.js': {
        path: 'utils/strings.js',
        kind: 'js',
        updatedAt: now,
        content: `
          // export const fakeExport = 1;
          export const labelFromTemplate = "safe export default string";
        `,
      },
    },
  );
  assert.equal(syncCompiled.ok, true);
  if (syncCompiled.ok) {
    await syncCompiled.module.activate({
      THREE,
      scene: viewport.scene,
      camera: viewport.camera,
      renderer: viewport.renderer,
      controls: viewport.controls,
      files: Object.freeze({}),
      onUpdate: () => () => {},
      onDispose: () => {},
    });
    assert.equal(viewport.scene.children.some((c) => c.name === 'SyncExtMesh_2'), true);
    viewport.scene.clear();
  }

  // Now verify full async native ESM ExtensionManager lifecycle with previously missing addons,
  // top-level await, import.meta, export default class, dynamic import, onUpdate, and onDispose.
  const fullExt: StoredExtension = {
    manifest: {
      id: 'ext.native-three',
      name: 'Native Three Features',
      version: '1.0.0',
      author: 'Tester',
      description: 'Pure JS and native Three.js features in extensions',
      entry: 'main.js',
    },
    files: {
      'main.js': {
        path: 'main.js',
        kind: 'js',
        updatedAt: now,
        content: `
          import * as T from 'three';
          import DefThree from 'three';
          import { Sky } from 'three/addons/objects/Sky.js';
          import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
          import * as BufferGeometryUtils from 'three/addons/utils/BufferGeometryUtils.js';
          import { RigBuilder, makeLights } from './scenes';
          export * as Shaders from './shaders/custom.js';

          const metaCheck = typeof import.meta === 'object';
          const delayedCfg = await Promise.resolve({ count: 5 });

          export default class ExtensionDefaultClass {
            describe() { return 'not invoked without new'; }
          }

          export async function activate({ THREE, scene, onUpdate, onDispose }) {
            if (!metaCheck) throw new Error('import.meta missing');
            if (DefThree !== THREE || T.Mesh !== THREE.Mesh || T.Cache !== THREE.Cache || T.REVISION !== THREE.REVISION) {
              throw new Error('Duplicate THREE instance');
            }
            if (typeof Sky !== 'function') throw new Error('Sky addon missing');
            if (typeof RoundedBoxGeometry !== 'function') throw new Error('RoundedBoxGeometry missing');
            if (typeof BufferGeometryUtils.mergeGeometries !== 'function') throw new Error('BufferGeometryUtils missing');

            const rig = new RigBuilder(THREE);
            const root = rig.buildGroup();
            root.add(makeLights(THREE));

            const dyn = await import('./dynamic/instanced.js');
            const inst = dyn.createInstancedPillar(THREE, delayedCfg.count);
            root.add(inst);

            const shaderMod = await import('./shaders/custom.js');
            const shaderMesh = shaderMod.createShaderQuad(THREE);
            if (!shaderMesh.material.vertexShader.includes('gl_Position')) {
              throw new Error('Shader source mutated');
            }
            root.add(shaderMesh);

            scene.add(root);

            const stopUpdate = onUpdate((dt) => {
              root.rotation.y += dt * 0.5;
            });

            onDispose(() => {
              stopUpdate();
              scene.remove(root);
            });
          }
        `,
      },
      'scenes/index.js': {
        path: 'scenes/index.js',
        kind: 'js',
        updatedAt: now,
        content: `
          export class RigBuilder {
            constructor(THREE) { this.THREE = THREE; }
            buildGroup() {
              const g = new this.THREE.Group();
              g.name = 'NativeExtGroup';
              return g;
            }
          }
          export function makeLights(THREE) {
            const g = new THREE.Group();
            g.add(new THREE.DirectionalLight(0xffffff, 1.5));
            g.add(new THREE.PointLight(0x38bdf8, 2, 20));
            g.add(new THREE.SpotLight(0xfbbf24, 2));
            g.add(new THREE.AmbientLight(0x404040, 0.4));
            g.add(new THREE.HemisphereLight(0xa5c8ff, 0x1e222b, 0.5));
            return g;
          }
        `,
      },
      'dynamic/instanced.js': {
        path: 'dynamic/instanced.js',
        kind: 'js',
        updatedAt: now,
        content: `
          const createInstancedPillar = (THREE, count) => {
            const inst = new THREE.InstancedMesh(
              new THREE.BoxGeometry(0.5, 0.5, 0.5),
              new THREE.MeshPhysicalMaterial({ color: 0x8b5cf6, transmission: 0.5, roughness: 0.2 }),
              count,
            );
            inst.name = 'NativeExtInstanced';
            return inst;
          };
          export { createInstancedPillar as default, createInstancedPillar };
        `,
      },
      'shaders/custom.js': {
        path: 'shaders/custom.js',
        kind: 'js',
        updatedAt: now,
        content: `
          const vertexShader = ${JSON.stringify(shaderText)};
          const fragmentShader = "varying vec2 vUv; void main() { gl_FragColor = vec4(vUv, 1.0, 1.0); }";
          export function createShaderQuad(THREE) {
            const mat = new THREE.ShaderMaterial({ vertexShader, fragmentShader });
            const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
            mesh.name = 'NativeExtShader';
            return mesh;
          }
        `,
      },
    },
    versions: [],
    enabled: false,
    updatedAt: now,
  };

  assert.equal(manager.installOrReplace(fullExt).ok, true);
  const actRes = await manager.activate('ext.native-three');
  assert.equal(actRes.ok, true, actRes.error);
  const group = viewport.scene.getObjectByName('NativeExtGroup');
  assert.ok(group);
  assert.ok(viewport.scene.getObjectByName('NativeExtInstanced'));
  assert.ok(viewport.scene.getObjectByName('NativeExtShader'));
  assert.equal(viewport.getUpdateCount(), 1);

  viewport.tick(0.1, 0.1);
  assert.ok(group.rotation.y > 0);

  await manager.disable('ext.native-three');
  assert.equal(viewport.getUpdateCount(), 0);
  assert.equal(viewport.scene.getObjectByName('NativeExtGroup'), undefined);
});

test('WorldRunner supports native Three.js capabilities (ShaderMaterial, RawShaderMaterial, AnimationMixer, Skeleton, Raycaster, WebGLRenderTarget, import.meta, index.js subfolders, export default class)', async () => {
  const viewport = createHeadlessViewportStub();
  const worldRuntime = new WorldRuntimeManager(viewport);

  let ws = createEmptyWorkspace();
  const add = (path: string, content: string) => {
    const r = createWorkspaceFile(ws, path, { content });
    assert.equal(r.ok, true, `Failed creating ${path}`);
    if (r.ok) ws = r.workspace;
  };

  add(
    'world/core/index.js',
    `
      import * as T from 'three';
      import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
      import { CopyShader } from 'three/addons/shaders/CopyShader.js';

      export const hasAddons = typeof ShaderPass === 'function' && Boolean(CopyShader);
      export const { fov = 60, keepDefault = 10 } = {};

      export function buildSkeletonRig() {
        const boneRoot = new T.Bone();
        const boneChild = new T.Bone();
        boneRoot.add(boneChild);
        const skeleton = new T.Skeleton([boneRoot, boneChild]);
        const clip = new T.AnimationClip('spin', 1, [
          new T.NumberKeyframeTrack('.rotation[y]', [0, 1], [0, Math.PI]),
        ]);
        const mesh = new T.Mesh(
          new T.BoxGeometry(1, 2, 1),
          new T.MeshPhysicalMaterial({ color: 0xf43f5e, clearcoat: 1, roughness: 0.1 }),
        );
        mesh.name = 'RiggedHeroMesh';
        const mixer = new T.AnimationMixer(mesh);
        mixer.clipAction(clip).play();
        return { mesh, mixer, skeleton };
      }
    `,
  );

  add(
    'main.js',
    `
      import * as THREE_NS from 'three';
      import THREE_DEF from 'three';
      import { hasAddons, fov, keepDefault, buildSkeletonRig } from './world/core';

      const metaOk = typeof import.meta === 'object';

      export default class HelperClassNotEntryFn {
        constructor() { this.ready = true; }
      }

      export function activate({ THREE, scene, camera, onUpdate, onDispose }) {
        if (!metaOk) throw new Error('import.meta failed');
        if (THREE_DEF !== THREE || THREE_NS.Mesh !== THREE.Mesh || THREE_NS.Cache !== THREE.Cache) {
          throw new Error('Duplicate THREE instance');
        }
        if (!hasAddons) throw new Error('ShaderPass / CopyShader failed');
        if (fov !== 60 || keepDefault !== 10) throw new Error('Destructuring default failed');

        const { mesh, mixer, skeleton } = buildSkeletonRig();
        const rawMat = new THREE.RawShaderMaterial({
          vertexShader: 'precision highp float; attribute vec3 position; uniform mat4 modelViewMatrix; uniform mat4 projectionMatrix; void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
          fragmentShader: 'precision highp float; void main() { gl_FragColor = vec4(0.2, 0.8, 1.0, 1.0); }',
        });
        const rawMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), rawMat);
        rawMesh.name = 'RawShaderMesh';

        const rt = new THREE.WebGLRenderTarget(64, 64);
        const raycaster = new THREE.Raycaster();
        raycaster.set(new THREE.Vector3(0, 0, 5), new THREE.Vector3(0, 0, -1));
        const hits = raycaster.intersectObject(mesh, false);
        if (!Array.isArray(hits) || skeleton.bones.length !== 2) {
          throw new Error('Raycaster or Skeleton check failed');
        }

        scene.add(mesh);
        scene.add(rawMesh);

        onUpdate((dt) => {
          mixer.update(dt);
          mesh.userData.rtSize = rt.width;
        });

        onDispose(() => {
          mixer.stopAllAction();
          skeleton.dispose();
          rt.dispose();
        });
      }
    `,
  );

  ws = setWorkspaceEntryFile(ws, 'main.js');
  const res = await worldRuntime.run(ws);
  assert.equal(res.ok, true, res.error);
  assert.ok(viewport.scene.getObjectByName('RiggedHeroMesh'));
  assert.ok(viewport.scene.getObjectByName('RawShaderMesh'));

  viewport.tick(0.25, 0.25);
  assert.equal(viewport.scene.getObjectByName('RiggedHeroMesh')?.userData.rtSize, 64);

  await worldRuntime.stop();
  assert.equal(viewport.scene.children.length, 0);
});

test('SpatialOptimizer preserves transmissive MeshPhysicalMaterial and disables static-bounds group culling on ShaderMaterial subtrees', () => {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
  camera.position.set(0, 0, 10);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();

  const opt = new SpatialOptimizer(scene);

  // 8 transmissive MeshPhysicalMaterial meshes must NOT be flattened into static proxies
  const glassGeo = new THREE.BoxGeometry(1, 1, 1);
  const glassMat = new THREE.MeshPhysicalMaterial({ color: 0xffffff, transmission: 0.9, ior: 1.5 });
  for (let i = 0; i < 8; i++) {
    const m = new THREE.Mesh(glassGeo, glassMat);
    m.position.set(i * 2, 0, 0);
    scene.add(m);
  }

  // Group containing 5 ShaderMaterial meshes far from origin must NOT be falsely group-culled
  // because vertex shaders may displace geometry beyond local static bounding boxes
  const shaderGroup = new THREE.Group();
  shaderGroup.position.set(500, 0, 0);
  const shaderMat = new THREE.ShaderMaterial();
  for (let i = 0; i < 5; i++) {
    shaderGroup.add(new THREE.Mesh(glassGeo, shaderMat));
  }
  scene.add(shaderGroup);

  opt.rebuild();
  assert.equal(opt.getStats().batchedSourceMeshes, 0);

  opt.preRender(camera, true, true, 720);
  assert.equal(shaderGroup.visible, true);
  opt.postRender();

  opt.dispose();
});

test('ES module parser handles template literal interpolations, NBSP/BOM, arrow default exports, regex braces, rest destructuring, and generators', async () => {
  const viewport = createHeadlessViewportStub();
  const worldRuntime = new WorldRuntimeManager(viewport);

  let ws = createEmptyWorkspace();
  const add = (path: string, content: string) => {
    const r = createWorkspaceFile(ws, path, { content });
    assert.equal(r.ok, true, `Failed creating ${path}`);
    if (r.ok) ws = r.workspace;
  };

  // Previously triggered `[Parsing] "helper.js": Unexpected token 'export'` or arrow syntax errors
  add(
    'helper.js',
    `\uFEFF\u00A0const tag = \`cube-\${1 + 2}-\${({ x: 4 }).x}\`;
if (tag.length > 0) /test{brace}/.test(tag);
\u00A0export const [head, ...tail] = [10, 20, 30];
export function* idGen() { yield tag; yield tail.join(','); }
export async function* asyncGen() { yield 99; }
export function createCube(THREE) {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ color: 0x00ff88 })
  );
  mesh.name = \`\${tag}-\${head}\`;
  return mesh;
}`,
  );

  add(
    'arrowDefault.js',
    `export default (v) => ({ doubled: v * 2 });`,
  );

  add(
    'asyncArrowDefault.js',
    `export default async (v) => v + 5;`,
  );

  add(
    'nested/utils/classMod.js',
    `export class PillarBuilder {
  constructor(height) { this.height = height; }
  build(THREE) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(1, this.height, 1));
    m.name = 'ClassPillar';
    return m;
  }
}`,
  );

  add(
    'main.js',
    `import * as THREE from 'three';
import { createCube, idGen } from './helper.js';
import fnSync from './arrowDefault.js';
import fnAsync from './asyncArrowDefault.js';
import { PillarBuilder } from './nested/utils/classMod.js';

let tickCount = 0;
let disposedCount = 0;

export function getCounts() { return { tickCount, disposedCount }; }

export async function activate({ scene, onUpdate, onDispose }) {
  const cube = createCube(THREE);
  const ids = Array.from(idGen());
  cube.userData.ids = ids;
  cube.userData.syncVal = fnSync(7).doubled;
  cube.userData.asyncVal = await fnAsync(7);
  scene.add(cube);

  const pillar = new PillarBuilder(4).build(THREE);
  scene.add(pillar);

  onUpdate(() => { tickCount++; });
  onDispose(() => { disposedCount++; });
}`,
  );

  ws = setWorkspaceEntryFile(ws, 'main.js');
  const res1 = await worldRuntime.run(ws);
  assert.equal(res1.ok, true, res1.error);

  const cube1 = viewport.scene.getObjectByName('cube-3-4-10');
  assert.ok(cube1);
  assert.deepEqual(cube1.userData.ids, ['cube-3-4', '20,30']);
  assert.equal(cube1.userData.syncVal, 14);
  assert.equal(cube1.userData.asyncVal, 12);
  assert.ok(viewport.scene.getObjectByName('ClassPillar'));
  assert.equal(viewport.getUpdateCount(), 1);

  // Stop -> edit helper.js -> re-run -> verify updated code executes without stale cache or duplicate objects/listeners
  await worldRuntime.stop();
  assert.equal(viewport.scene.children.length, 0);
  assert.equal(viewport.getUpdateCount(), 0);

  ws = updateWorkspaceFileContent(
    ws,
    'helper.js',
    `const tag = \`cube-\${2 + 5}\`;
export function* idGen() { yield tag; }
export function createCube(THREE) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
  mesh.name = \`\${tag}-v2\`;
  return mesh;
}`,
  );

  const res2 = await worldRuntime.run(ws);
  assert.equal(res2.ok, true, res2.error);
  assert.equal(viewport.scene.getObjectByName('cube-3-4-10'), undefined);
  assert.ok(viewport.scene.getObjectByName('cube-7-v2'));
  assert.equal(viewport.getUpdateCount(), 1);

  // Edit main.js and re-run again -> still only 1 update listener & 1 PillarBuilder mesh
  ws = updateWorkspaceFileContent(
    ws,
    'main.js',
    `import { createCube } from './helper.js';
export function activate({ THREE, scene, onUpdate }) {
  const c = createCube(THREE);
  c.name = 'MainEditedCube';
  scene.add(c);
  onUpdate(() => {});
}`,
  );

  const res3 = await worldRuntime.run(ws);
  assert.equal(res3.ok, true, res3.error);
  assert.equal(viewport.scene.children.filter((c) => c.name === 'MainEditedCube').length, 1);
  assert.equal(viewport.getUpdateCount(), 1);

  await worldRuntime.stop();
});

test('WorldRunner syntax diagnostics include exact file, stage, dependency path, and line for unclosed delimiters', async () => {
  const viewport = createHeadlessViewportStub();
  const worldRuntime = new WorldRuntimeManager(viewport);

  let ws = createEmptyWorkspace();
  ws = (createWorkspaceFile(ws, 'main.js', {
    content: `import { x } from './helper.js';\nconsole.log(x);`,
  }) as { ok: true; workspace: typeof ws }).workspace;
  ws = (createWorkspaceFile(ws, 'helper.js', {
    content: `const a = 1;\nexport function broken() {\n  return 42;\n`,
  }) as { ok: true; workspace: typeof ws }).workspace;
  ws = setWorkspaceEntryFile(ws, 'main.js');

  const res = await worldRuntime.run(ws);
  assert.equal(res.ok, false);
  assert.match(res.error ?? '', /\[Parsing\]/);
  assert.match(res.error ?? '', /"helper\.js":2:/);
  assert.match(res.error ?? '', /imported by "main\.js"/);
});


