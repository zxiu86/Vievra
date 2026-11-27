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
  migrateAndNormalizeProject,
} from '../persistence/ProjectSchema';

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
