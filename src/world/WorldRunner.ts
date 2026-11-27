import * as THREE from 'three';
import { TypedEventEmitter } from '../core/events/TypedEventEmitter';
import { AssetResourceCache } from '../core/runtime/AssetResourceCache';
import { InitializationScheduler } from '../core/runtime/InitializationScheduler';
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

function buildCompiledWorkspaceProgram(
  workspace: WorldWorkspaceData,
  assetUrlMap: Record<string, string>,
  skipPreValidation = false,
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

  if (!skipPreValidation) {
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

export function compileWorldWorkspace(
  workspace: WorldWorkspaceData,
  assetUrlMap: Record<string, string> = {},
): { ok: true; program: CompiledWorldProgram; entryFile: string } | { ok: false; error: string } {
  return buildCompiledWorkspaceProgram(workspace, assetUrlMap, false);
}

export async function compileWorldWorkspaceAsync(
  workspace: WorldWorkspaceData,
  assetUrlMap: Record<string, string> = {},
  scheduler?: InitializationScheduler,
): Promise<{ ok: true; program: CompiledWorldProgram; entryFile: string } | { ok: false; error: string }> {
  const jsEntries = Object.values(workspace.entries).filter(
    (item) =>
      item.type === 'file' &&
      isJavaScriptEntryCandidate(item.path) &&
      item.encoding !== 'dataUrl',
  );

  let totalChars = 0;
  for (let i = 0; i < jsEntries.length; i++) {
    totalChars += jsEntries[i].content?.length ?? 0;
  }

  // Fast synchronous path for lightweight/typical workspaces (zero scheduler overhead)
  if (!scheduler || (jsEntries.length <= 16 && totalChars <= 120_000)) {
    return buildCompiledWorkspaceProgram(workspace, assetUrlMap, false);
  }

  let syntaxError: string | null = null;
  const ok = await scheduler.processInBatches(
    jsEntries,
    (item) => {
      if (syntaxError) return;
      try {
        const checkBody = transformJsModuleSource(item.content ?? '');
        new Function('module', 'exports', 'require', '__require', '__runtime', checkBody);
      } catch (err) {
        syntaxError = err instanceof Error ? err.message : String(err);
      }
    },
    {
      fastThreshold: 16,
      minBatchSize: 4,
      priority: 'high',
      label: 'world-script-compile',
    },
  );

  if (!ok) {
    return { ok: false, error: 'World compilation cancelled.' };
  }
  if (syntaxError) {
    return { ok: false, error: syntaxError };
  }

  return buildCompiledWorkspaceProgram(workspace, assetUrlMap, true);
}

export class WorldRuntimeManager {
  readonly events = new TypedEventEmitter<WorldRuntimeEvents>();

  private viewport: NoveraViewport;
  private state: WorldRuntimeState = { status: 'idle', entryFile: null };
  private compiled: CompiledWorldProgram | null = null;
  private disposers: Array<() => void> = [];
  private restoreUrlModifier: (() => void) | null = null;

  private assetCache = new AssetResourceCache();
  private initScheduler = new InitializationScheduler({ sliceBudgetMs: 6 });
  private runSeq = 0;

  constructor(viewport: NoveraViewport) {
    this.viewport = viewport;
  }

  getState(): WorldRuntimeState {
    return { ...this.state };
  }

  clearAssetCache(): void {
    this.assetCache.clearAll();
  }

  async run(workspace: WorldWorkspaceData): Promise<{ ok: boolean; error?: string }> {
    const runStartMs = performance.now();
    const seq = ++this.runSeq;

    this.initScheduler.cancelPending();
    (this.viewport as { cancelPendingInit?: () => void }).cancelPendingInit?.();

    await this.stop();
    if (seq !== this.runSeq) {
      return { ok: false, error: 'World run superseded.' };
    }

    const prep = await this.assetCache.prepareWorkspaceAssets(workspace);
    if (seq !== this.runSeq) {
      return { ok: false, error: 'World run superseded.' };
    }

    const compiled = await compileWorldWorkspaceAsync(
      workspace,
      prep.assetUrlMap,
      this.initScheduler,
    );
    if (seq !== this.runSeq) {
      return { ok: false, error: 'World run superseded.' };
    }

    if (!compiled.ok) {
      this.state = {
        status: 'error',
        entryFile: workspace.entryFile,
        errorMessage: compiled.error,
      };
      this.emitState();
      return { ok: false, error: compiled.error };
    }

    this.compiled = compiled.program;
    this.installAssetUrlModifier(prep.assetUrlMap);

    const ctx: NoveraRuntimeContext = {
      THREE,
      scene: this.viewport.scene,
      camera: this.viewport.camera,
      renderer: this.viewport.renderer,
      controls: this.viewport.controls,
      files: Object.freeze(prep.filesMap),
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

      if (seq !== this.runSeq) {
        await this.stop();
        return { ok: false, error: 'World run superseded.' };
      }

      const worldInitMs = Math.round((performance.now() - runStartMs) * 100) / 100;
      (
        this.viewport as {
          recordStartupMetrics?: (m: { worldInitMs?: number; assetPrepMs?: number }) => void;
        }
      ).recordStartupMetrics?.({
        worldInitMs,
        assetPrepMs: prep.prepDurationMs,
      });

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
    this.initScheduler.cancelPending();
    (this.viewport as { cancelPendingInit?: () => void }).cancelPendingInit?.();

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
    (this.viewport as { notifyWorldStopped?: () => void }).notifyWorldStopped?.();
    this.viewport.requestRender();
  }

  dispose(): void {
    this.runSeq++;
    this.initScheduler.dispose();
    this.assetCache.dispose();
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

  private emitState(): void {
    this.events.emit('world:status', this.getState());
  }
}
