import * as THREE from 'three';
import { TypedEventEmitter } from '../core/events/TypedEventEmitter';
import {
  resolveRelativeModulePath,
  transformJsModuleSource,
} from '../core/runtime/moduleTransform';
import { resolveThreeAddonModule } from '../core/runtime/threeAddons';
import { disposeObject3DResources, type NoveraViewport } from '../core/runtime/NoveraViewport';
import type { WorldWorkspaceData, WorldWorkspaceEntry } from '../core/types';
import type { NoveraRuntimeContext } from '../extensions/ExtensionTypes';
import { getFileExtension, isJavaScriptEntryCandidate } from './workspaceLogic';

export const WORLD_RUNTIME_OWNER_ID = '__novera_world__';

export type WorldRuntimeStatus = 'idle' | 'running' | 'error';

export interface WorldRuntimeState {
  status: WorldRuntimeStatus;
  entryFile: string | null;
  errorMessage?: string;
}

export interface WorldRuntimeEvents extends Record<string, unknown> {
  'world:status': WorldRuntimeState;
}

export interface CompiledWorldProgram {
  activate: (ctx: NoveraRuntimeContext) => void | Promise<void>;
  deactivate?: () => void | Promise<void>;
}

function dataUrlToBlobUrl(dataUrl: string): string | null {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return null;
  if (typeof atob !== 'function') return null;
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return null;
  const header = dataUrl.slice(0, commaIdx);
  const body = dataUrl.slice(commaIdx + 1);
  const mimeMatch = /^data:([^;]+);base64$/i.exec(header);
  if (!mimeMatch) return null;
  try {
    const binStr = atob(body);
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) {
      bytes[i] = binStr.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: mimeMatch[1] || 'application/octet-stream' });
    return URL.createObjectURL(blob);
  } catch {
    return null;
  }
}

export function compileWorldWorkspace(
  workspace: WorldWorkspaceData,
  assetUrlMap: Record<string, string> = {},
): { ok: true; program: CompiledWorldProgram; entryFile: string } | { ok: false; error: string } {
  const entryPath = workspace.entryFile;
  if (!entryPath) {
    return { ok: false, error: 'No entry file selected for this world.' };
  }
  const entry = workspace.entries[entryPath];
  if (!entry || entry.type !== 'file') {
    return { ok: false, error: `Entry file "${entryPath}" was not found in the world workspace.` };
  }
  const entrySource = entry.content ?? '';
  if (!entrySource.trim()) {
    return { ok: false, error: `Entry file "${entryPath}" is empty.` };
  }

  const files = workspace.entries;
  const moduleCache = new Map<string, Record<string, unknown>>();

  const loadModule = (
    filePath: string,
    runtime: NoveraRuntimeContext,
  ): Record<string, unknown> => {
    if (moduleCache.has(filePath)) {
      return moduleCache.get(filePath)!;
    }
    const item: WorldWorkspaceEntry | undefined = files[filePath];
    if (!item || item.type !== 'file') {
      throw new Error(`Module "${filePath}" not found in world workspace.`);
    }

    const ext = getFileExtension(filePath);
    if (item.encoding === 'dataUrl') {
      const resolvedUrl = assetUrlMap[filePath] ?? item.content ?? '';
      const assetMod = { default: resolvedUrl };
      moduleCache.set(filePath, assetMod);
      return assetMod;
    }
    if (ext === '.json') {
      const parsed = JSON.parse(item.content ?? '{}') as Record<string, unknown>;
      moduleCache.set(filePath, parsed);
      return parsed;
    }
    if (!isJavaScriptEntryCandidate(filePath)) {
      const textMod = { default: item.content ?? '' };
      moduleCache.set(filePath, textMod);
      return textMod;
    }

    const module = { exports: {} as Record<string, unknown> };
    moduleCache.set(filePath, module.exports);

    const localRequire = (spec: string): Record<string, unknown> => {
      const addon = resolveThreeAddonModule(spec);
      if (addon) return addon;
      const resolved = resolveRelativeModulePath(filePath, spec);
      if (files[resolved]?.type === 'file') return loadModule(resolved, runtime);
      if (files[`${resolved}.js`]?.type === 'file') return loadModule(`${resolved}.js`, runtime);
      if (files[`${resolved}.mjs`]?.type === 'file') return loadModule(`${resolved}.mjs`, runtime);
      if (files[`${resolved}.json`]?.type === 'file') return loadModule(`${resolved}.json`, runtime);
      throw new Error(`Cannot resolve "${spec}" from "${filePath}".`);
    };

    const wrapped = transformJsModuleSource(item.content ?? '');
    const fn = new Function(
      'module',
      'exports',
      'require',
      '__require',
      '__runtime',
      wrapped,
    ) as (
      m: { exports: Record<string, unknown> },
      e: Record<string, unknown>,
      req: (s: string) => Record<string, unknown>,
      lreq: (s: string) => Record<string, unknown>,
      rt: NoveraRuntimeContext,
    ) => void;

    fn(module, module.exports, localRequire, localRequire, runtime);
    return module.exports;
  };

  // Pre-validate syntax of every JS file in the workspace before running
  try {
    for (const item of Object.values(files)) {
      if (item.type === 'file' && isJavaScriptEntryCandidate(item.path) && item.encoding !== 'dataUrl') {
        const checkBody = transformJsModuleSource(item.content ?? '');
        new Function('module', 'exports', 'require', '__require', '__runtime', checkBody);
      }
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  return {
    ok: true,
    entryFile: entryPath,
    program: {
      activate: async (ctx: NoveraRuntimeContext) => {
        const exportsObj = loadModule(entryPath, ctx);
        const def = exportsObj.default as
          | ((c: NoveraRuntimeContext) => void | Promise<void>)
          | { activate?: (c: NoveraRuntimeContext) => void | Promise<void> }
          | undefined;

        if (typeof exportsObj.activate === 'function') {
          await (exportsObj.activate as (c: NoveraRuntimeContext) => void | Promise<void>)(ctx);
        } else if (typeof def === 'function') {
          await def(ctx);
        } else if (def && typeof def.activate === 'function') {
          await def.activate(ctx);
        }
      },
      deactivate: async () => {
        const entryExports = moduleCache.get(entryPath);
        if (entryExports && typeof entryExports.deactivate === 'function') {
          await (entryExports.deactivate as () => void | Promise<void>)();
        }
      },
    },
  };
}

export class WorldRuntimeManager {
  readonly events = new TypedEventEmitter<WorldRuntimeEvents>();

  private viewport: NoveraViewport;
  private state: WorldRuntimeState = { status: 'idle', entryFile: null };
  private compiled: CompiledWorldProgram | null = null;
  private disposers: Array<() => void> = [];
  private blobUrls: string[] = [];
  private restoreUrlModifier: (() => void) | null = null;

  constructor(viewport: NoveraViewport) {
    this.viewport = viewport;
  }

  getState(): WorldRuntimeState {
    return { ...this.state };
  }

  async run(workspace: WorldWorkspaceData): Promise<{ ok: boolean; error?: string }> {
    await this.stop();

    const filesMap: Record<string, string> = {};
    const assetUrlMap: Record<string, string> = {};
    const createdBlobUrls: string[] = [];

    for (const entry of Object.values(workspace.entries)) {
      if (entry.type !== 'file') continue;
      if (entry.encoding === 'dataUrl' && entry.content) {
        const blobUrl = dataUrlToBlobUrl(entry.content) ?? entry.content;
        if (blobUrl.startsWith('blob:')) {
          createdBlobUrls.push(blobUrl);
        }
        assetUrlMap[entry.path] = blobUrl;
        filesMap[entry.path] = blobUrl;
      } else {
        filesMap[entry.path] = entry.content ?? '';
      }
    }

    const compiled = compileWorldWorkspace(workspace, assetUrlMap);
    if (!compiled.ok) {
      this.revokeUrls(createdBlobUrls);
      this.state = {
        status: 'error',
        entryFile: workspace.entryFile,
        errorMessage: compiled.error,
      };
      this.emitState();
      return { ok: false, error: compiled.error };
    }

    this.blobUrls = createdBlobUrls;
    this.compiled = compiled.program;
    this.installAssetUrlModifier(assetUrlMap);

    const ctx: NoveraRuntimeContext = {
      THREE,
      scene: this.viewport.scene,
      camera: this.viewport.camera,
      renderer: this.viewport.renderer,
      controls: this.viewport.controls,
      files: Object.freeze(filesMap),
      onUpdate: (fn) => {
        const unsub = this.viewport.registerUpdate(WORLD_RUNTIME_OWNER_ID, fn, (err) => {
          this.handleRuntimeError(workspace.entryFile, err);
        });
        this.disposers.push(unsub);
        return unsub;
      },
      onDispose: (fn) => {
        this.disposers.push(fn);
      },
    };

    const onChildAddedTag = (event: { child: THREE.Object3D }) => {
      if (event.child.userData?.__noveraCoreHelper) return;
      event.child.userData.__noveraWorldOwned = true;
    };

    try {
      this.viewport.scene.addEventListener('childadded', onChildAddedTag);
      this.viewport.setActiveTaggingExtension(WORLD_RUNTIME_OWNER_ID);
      await compiled.program.activate(ctx);
      this.viewport.setActiveTaggingExtension(null);
      this.viewport.scene.removeEventListener('childadded', onChildAddedTag);

      this.state = {
        status: 'running',
        entryFile: compiled.entryFile,
        errorMessage: undefined,
      };
      (this.viewport as { notifySceneUpdated?: () => void }).notifySceneUpdated?.();
      this.viewport.requestRender();
      this.emitState();
      return { ok: true };
    } catch (err) {
      this.viewport.setActiveTaggingExtension(null);
      this.viewport.scene.removeEventListener('childadded', onChildAddedTag);
      await this.stop({ preserveError: true });
      const message = err instanceof Error ? err.message : String(err);
      this.state = {
        status: 'error',
        entryFile: workspace.entryFile,
        errorMessage: message,
      };
      this.emitState();
      return { ok: false, error: message };
    }
  }

  async stop(options: { preserveError?: boolean; entryFile?: string | null } = {}): Promise<void> {
    if (this.compiled?.deactivate) {
      try {
        await this.compiled.deactivate();
      } catch (err) {
        console.error('[WorldRuntime] deactivate error:', err);
      }
    }
    this.compiled = null;

    this.viewport.removeUpdatesForExtension(WORLD_RUNTIME_OWNER_ID);
    for (const fn of this.disposers) {
      try {
        fn();
      } catch (err) {
        console.error('[WorldRuntime] dispose callback error:', err);
      }
    }
    this.disposers = [];

    if (this.restoreUrlModifier) {
      this.restoreUrlModifier();
      this.restoreUrlModifier = null;
    }
    this.revokeUrls(this.blobUrls);
    this.blobUrls = [];

    // Remove & dispose objects created by the world's previous script run, leaving extension objects untouched
    const toRemove = this.viewport.scene.children.filter(
      (c) => !c.userData?.__noveraCoreHelper && c.userData?.__noveraWorldOwned === true,
    );
    for (const obj of toRemove) {
      this.viewport.scene.remove(obj);
      disposeObject3DResources(obj);
    }

    if (!options.preserveError) {
      this.state = {
        status: 'idle',
        entryFile: options.entryFile ?? this.state.entryFile,
        errorMessage: undefined,
      };
      this.emitState();
    }
    this.viewport.requestRender();
  }

  dispose(): void {
    void this.stop();
  }

  private installAssetUrlModifier(assetUrlMap: Record<string, string>): void {
    if (this.restoreUrlModifier) {
      this.restoreUrlModifier();
      this.restoreUrlModifier = null;
    }
    if (Object.keys(assetUrlMap).length === 0) return;

    const mgr = THREE.DefaultLoadingManager as THREE.LoadingManager & {
      urlModifier?: (url: string) => string;
    };
    const prevModifier = mgr.urlModifier;

    mgr.setURLModifier((rawUrl: string) => {
      if (/^(https?:|data:|blob:)/i.test(rawUrl)) {
        return prevModifier ? prevModifier(rawUrl) : rawUrl;
      }
      const normalized = rawUrl
        .replace(/\\/g, '/')
        .replace(/^\.\//, '')
        .replace(/^\/+/, '');
      if (assetUrlMap[normalized]) {
        return assetUrlMap[normalized];
      }
      return prevModifier ? prevModifier(rawUrl) : rawUrl;
    });

    this.restoreUrlModifier = () => {
      mgr.setURLModifier(prevModifier as (url: string) => string);
    };
  }

  private handleRuntimeError(entryFile: string | null, err: unknown): void {
    void this.stop({ preserveError: true });
    this.state = {
      status: 'error',
      entryFile,
      errorMessage: err instanceof Error ? err.message : String(err),
    };
    this.emitState();
  }

  private revokeUrls(urls: string[]): void {
    if (typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return;
    for (const url of urls) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore
      }
    }
  }

  private emitState(): void {
    this.events.emit('world:status', this.getState());
  }
}
