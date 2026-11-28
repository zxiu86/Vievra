import * as THREE from 'three';
import { TypedEventEmitter } from '../core/events/TypedEventEmitter';
import { AssetResourceCache } from '../core/runtime/AssetResourceCache';
import {
  ExecutionScope,
  type ExecutionViewportAdapter,
} from '../core/runtime/ExecutionScope';
import { InitializationScheduler } from '../core/runtime/InitializationScheduler';
import { disposeObject3DResources, type NoveraViewport } from '../core/runtime/NoveraViewport';
import type { WorldWorkspaceData } from '../core/types';
import type { NoveraRuntimeContext } from '../extensions/ExtensionTypes';
import {
  createWorldModuleSession,
  validateWorldWorkspaceGraph,
  type WorldModuleActivateOptions,
  type WorldModuleRunSession,
} from './WorldModuleLoader';

export const WORLD_RUNTIME_OWNER_ID = '__novera_world__';

export type WorldRuntimeStatus =
  | 'idle'
  | 'initializing'
  | 'running'
  | 'stopping'
  | 'failed';

export interface WorldRuntimeState {
  status: WorldRuntimeStatus;
  entryFile: string | null;
  errorMessage?: string;
  loadingStage?: string;
  itemsLoaded?: number;
  itemsTotal?: number;
  currentAsset?: string;
}

export interface WorldRuntimeEvents extends Record<string, unknown> {
  'world:status': WorldRuntimeState;
}

export interface CompiledWorldProgram {
  activate: (
    ctx: NoveraRuntimeContext,
    options?: WorldModuleActivateOptions,
  ) => void | Promise<void>;
  deactivate?: () => void | Promise<void>;
  dispose?: () => void;
}

function yieldToBrowserUi(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof MessageChannel !== 'undefined') {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => {
        ch.port1.close();
        ch.port2.close();
        resolve();
      };
      ch.port2.postMessage(null);
      return;
    }
    setTimeout(resolve, 0);
  });
}

function buildCompiledProgramFromValidation(
  workspace: WorldWorkspaceData,
  assetUrlMap: Record<string, string>,
  preScanned?: Map<string, ReturnType<typeof import('../core/runtime/moduleTransform').scanEsModule>>,
): { ok: true; program: CompiledWorldProgram; entryFile: string } | { ok: false; error: string } {
  const valid = validateWorldWorkspaceGraph(workspace);
  if (!valid.ok) {
    return valid;
  }

  let session: WorldModuleRunSession | null = null;
  const ensureSession = (): WorldModuleRunSession => {
    if (!session) {
      session = createWorldModuleSession(
        workspace,
        assetUrlMap,
        preScanned ?? valid.scannedCache,
      );
    }
    return session;
  };

  return {
    ok: true,
    entryFile: valid.entryFile,
    program: {
      activate: async (ctx: NoveraRuntimeContext, options?: WorldModuleActivateOptions) => {
        await ensureSession().activate(ctx, options);
      },
      deactivate: async () => {
        await session?.deactivate();
      },
      dispose: () => {
        session?.dispose();
        session = null;
      },
    },
  };
}

export function compileWorldWorkspace(
  workspace: WorldWorkspaceData,
  assetUrlMap: Record<string, string> = {},
): { ok: true; program: CompiledWorldProgram; entryFile: string } | { ok: false; error: string } {
  return buildCompiledProgramFromValidation(workspace, assetUrlMap);
}

export async function compileWorldWorkspaceAsync(
  workspace: WorldWorkspaceData,
  assetUrlMap: Record<string, string> = {},
  scheduler?: InitializationScheduler,
): Promise<{ ok: true; program: CompiledWorldProgram; entryFile: string } | { ok: false; error: string }> {
  if (scheduler && Object.keys(workspace.entries).length > 24) {
    await scheduler.schedule(() => false, { priority: 'high', label: 'world-compile-yield' });
  }
  return buildCompiledProgramFromValidation(workspace, assetUrlMap);
}

export class WorldRuntimeManager {
  readonly events = new TypedEventEmitter<WorldRuntimeEvents>();

  private viewport: NoveraViewport;
  private state: WorldRuntimeState = { status: 'idle', entryFile: null };
  private compiled: CompiledWorldProgram | null = null;
  private activeScope: ExecutionScope | null = null;
  private restoreUrlModifier: (() => void) | null = null;
  private restoreLoadingHooks: (() => void) | null = null;
  private activeChildTagger: ((event: { child: THREE.Object3D }) => void) | null = null;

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
    this.activeScope?.markAbort();

    await this.teardownActiveExecution({ suppressEmit: true });
    if (seq !== this.runSeq) {
      return { ok: false, error: 'World run superseded.' };
    }

    this.state = {
      status: 'initializing',
      entryFile: workspace.entryFile,
      loadingStage: 'Preparing workspace assets...',
      itemsLoaded: 0,
      itemsTotal: 0,
    };
    this.emitState();

    // Yield once so the initializing indicator paints cleanly before heavy work begins
    await yieldToBrowserUi();
    if (seq !== this.runSeq) {
      return { ok: false, error: 'World run stopped or superseded.' };
    }

    const prep = await this.assetCache.prepareWorkspaceAssets(
      workspace,
      (loaded, total, currentPath) => {
        if (seq !== this.runSeq || this.state.status !== 'initializing') return;
        this.state = {
          ...this.state,
          loadingStage: total > 0 ? `Preparing assets (${loaded}/${total})` : 'Preparing workspace...',
          itemsLoaded: loaded,
          itemsTotal: total,
          currentAsset: currentPath,
        };
        this.emitState();
      },
    );
    if (seq !== this.runSeq) {
      return { ok: false, error: 'World run stopped or superseded.' };
    }

    this.state = {
      status: 'initializing',
      entryFile: workspace.entryFile,
      loadingStage: 'Linking modules...',
      itemsLoaded: 0,
      itemsTotal: 0,
    };
    this.emitState();

    const compiled = await compileWorldWorkspaceAsync(
      workspace,
      prep.assetUrlMap,
      this.initScheduler,
    );
    if (seq !== this.runSeq) {
      if (compiled.ok) compiled.program.dispose?.();
      return { ok: false, error: 'World run stopped or superseded.' };
    }

    if (!compiled.ok) {
      this.state = {
        status: 'failed',
        entryFile: workspace.entryFile,
        errorMessage: compiled.error,
      };
      this.emitState();
      return { ok: false, error: compiled.error };
    }

    const scope = new ExecutionScope({
      ownerId: WORLD_RUNTIME_OWNER_ID,
      kind: 'world',
      viewport: this.viewport as unknown as ExecutionViewportAdapter,
      files: Object.freeze(prep.filesMap),
      onUpdateError: (err) => {
        if (seq !== this.runSeq) return;
        this.handleRuntimeError(workspace.entryFile, err);
      },
      disposeObjectResources: disposeObject3DResources,
    });

    this.compiled = compiled.program;
    this.activeScope = scope;
    this.installAssetUrlModifier(prep.assetUrlMap);
    this.installLoadingProgressHooks(seq);

    // Belt-and-suspenders child tagger while this world execution is active
    const onChildAddedTag = (event: { child: THREE.Object3D }) => {
      if (event.child.userData?.__noveraCoreHelper) return;
      if (scope.isAborted() || seq !== this.runSeq) return;
      const activeExt = (
        this.viewport as { getActiveTaggingExtension?: () => string | null }
      ).getActiveTaggingExtension?.();
      if (activeExt && activeExt !== WORLD_RUNTIME_OWNER_ID) return;
      event.child.userData.__noveraWorldOwned = true;
      event.child.userData.__noveraExtensionId = WORLD_RUNTIME_OWNER_ID;
      event.child.userData.__noveraExecutionId = scope.executionId;
    };
    this.activeChildTagger = onChildAddedTag;
    this.viewport.scene.addEventListener('childadded', onChildAddedTag);

    try {
      this.state = {
        status: 'initializing',
        entryFile: compiled.entryFile,
        loadingStage: 'Initializing world...',
      };
      this.emitState();

      this.viewport.setActiveTaggingExtension(WORLD_RUNTIME_OWNER_ID);
      const activatePromise = Promise.resolve().then(() =>
        compiled.program.activate(scope.ctx, {
          isAborted: () => scope.isAborted() || seq !== this.runSeq,
          scopedGlobals: scope.scopedGlobals,
        }),
      );
      activatePromise.catch(() => {
        // Prevent unhandled rejection if activate fails after stop/supersede won the race
      });
      await Promise.race([activatePromise, scope.waitForAbort()]);
      this.viewport.setActiveTaggingExtension(null);

      if (seq !== this.runSeq || scope.isAborted()) {
        await this.teardownActiveExecution({ suppressEmit: true });
        return { ok: false, error: 'World run stopped or superseded.' };
      }

      if (performance.now() - runStartMs > 12) {
        await yieldToBrowserUi();
        if (seq !== this.runSeq || scope.isAborted()) {
          await this.teardownActiveExecution({ suppressEmit: true });
          return { ok: false, error: 'World run stopped or superseded.' };
        }
      }

      const vpAny = this.viewport as {
        compileShadersNonBlocking?: () => Promise<void>;
        notifySceneUpdated?: () => void;
        recordStartupMetrics?: (m: { worldInitMs?: number; assetPrepMs?: number }) => void;
      };

      vpAny.notifySceneUpdated?.();
      await vpAny.compileShadersNonBlocking?.();

      if (seq !== this.runSeq || scope.isAborted()) {
        await this.teardownActiveExecution({ suppressEmit: true });
        return { ok: false, error: 'World run stopped or superseded.' };
      }

      const worldInitMs = Math.round((performance.now() - runStartMs) * 100) / 100;
      vpAny.recordStartupMetrics?.({
        worldInitMs,
        assetPrepMs: prep.prepDurationMs,
      });

      this.state = {
        status: 'running',
        entryFile: compiled.entryFile,
        errorMessage: undefined,
      };
      this.viewport.requestRender();
      this.emitState();
      return { ok: true };
    } catch (err) {
      this.viewport.setActiveTaggingExtension(null);
      if (seq !== this.runSeq || scope.isAborted()) {
        await this.teardownActiveExecution({ suppressEmit: true });
        return { ok: false, error: 'World run stopped or superseded.' };
      }
      await this.teardownActiveExecution({ preserveError: true, suppressEmit: true });
      const message = err instanceof Error ? err.message : String(err);
      this.state = {
        status: 'failed',
        entryFile: workspace.entryFile,
        errorMessage: message,
      };
      this.emitState();
      return { ok: false, error: message };
    }
  }

  async stop(
    options: { preserveError?: boolean; entryFile?: string | null; suppressEmit?: boolean } = {},
  ): Promise<void> {
    // Advance runSeq so any in-flight run() immediately aborts instead of creating a zombie world
    const stopSeq = ++this.runSeq;
    this.activeScope?.markAbort();

    if (!options.preserveError && !options.suppressEmit) {
      this.state = {
        status: 'stopping',
        entryFile: options.entryFile !== undefined ? options.entryFile : this.state.entryFile,
        errorMessage: undefined,
      };
      this.emitState();
    }

    await this.teardownActiveExecution(options);

    if (stopSeq !== this.runSeq) {
      // A newer run() started while stopping; do not overwrite its state with 'idle'.
      return;
    }

    if (!options.preserveError && !options.suppressEmit) {
      this.state = {
        status: 'idle',
        entryFile: options.entryFile !== undefined ? options.entryFile : this.state.entryFile,
        errorMessage: undefined,
      };
      this.emitState();
    }
  }

  private async teardownActiveExecution(
    options: { preserveError?: boolean; entryFile?: string | null; suppressEmit?: boolean } = {},
  ): Promise<void> {
    this.initScheduler.cancelPending();
    (this.viewport as { cancelPendingInit?: () => void }).cancelPendingInit?.();

    const scope = this.activeScope;
    scope?.markAbort();

    if (this.activeChildTagger) {
      this.viewport.scene.removeEventListener('childadded', this.activeChildTagger);
      this.activeChildTagger = null;
    }

    if (this.restoreLoadingHooks) {
      this.restoreLoadingHooks();
      this.restoreLoadingHooks = null;
    }

    if (this.restoreUrlModifier) {
      this.restoreUrlModifier();
      this.restoreUrlModifier = null;
    }

    const program = this.compiled;
    this.compiled = null;
    this.activeScope = null;

    if (program) {
      try {
        await program.deactivate?.();
      } catch (err) {
        console.error('[WorldRuntime] deactivate error:', err);
      }
      try {
        program.dispose?.();
      } catch (err) {
        console.error('[WorldRuntime] module session dispose error:', err);
      }
    }

    this.viewport.removeUpdatesForExtension(WORLD_RUNTIME_OWNER_ID);

    if (scope) {
      scope.dispose({ cleanupSceneObjects: true });
    }

    // Final safety sweep for any world-owned children tagged on the shared scene
    const toRemove = this.viewport.scene.children.filter(
      (c) => !c.userData?.__noveraCoreHelper && c.userData?.__noveraWorldOwned === true,
    );
    for (const obj of toRemove) {
      this.viewport.scene.remove(obj);
      disposeObject3DResources(obj);
    }

    if (this.viewport.getActiveTaggingExtension?.() === WORLD_RUNTIME_OWNER_ID) {
      this.viewport.setActiveTaggingExtension(null);
    }

    (this.viewport as { notifyWorldStopped?: () => void }).notifyWorldStopped?.();
    this.viewport.requestRender();
    void options;
  }

  dispose(): void {
    this.runSeq++;
    this.activeScope?.markAbort();
    this.initScheduler.dispose();
    this.assetCache.dispose();
    void this.teardownActiveExecution({ suppressEmit: true });
  }

  private installLoadingProgressHooks(seq: number): void {
    if (this.restoreLoadingHooks) {
      this.restoreLoadingHooks();
      this.restoreLoadingHooks = null;
    }

    const mgr = THREE.DefaultLoadingManager;
    const prevOnStart = mgr.onStart;
    const prevOnProgress = mgr.onProgress;
    const prevOnLoad = mgr.onLoad;
    const prevOnError = mgr.onError;

    const extractName = (url: string) => {
      if (url.startsWith('blob:')) return 'asset';
      const idx = url.lastIndexOf('/');
      return idx >= 0 ? url.slice(idx + 1) : url;
    };

    mgr.onStart = (url, loaded, total) => {
      prevOnStart?.(url, loaded, total);
      if (seq !== this.runSeq) return;
      if (this.state.status === 'initializing' || this.state.status === 'running') {
        this.state = {
          ...this.state,
          loadingStage: 'Loading 3D assets...',
          itemsLoaded: loaded,
          itemsTotal: total,
          currentAsset: extractName(url),
        };
        this.emitState();
      }
    };

    mgr.onProgress = (url, loaded, total) => {
      prevOnProgress?.(url, loaded, total);
      if (seq !== this.runSeq) return;
      if (this.state.status === 'initializing' || this.state.status === 'running') {
        this.state = {
          ...this.state,
          loadingStage: `Loading assets (${loaded}/${total})`,
          itemsLoaded: loaded,
          itemsTotal: total,
          currentAsset: extractName(url),
        };
        this.emitState();
      }
    };

    mgr.onLoad = () => {
      prevOnLoad?.();
      if (seq !== this.runSeq) return;
      if (this.state.status === 'running' || this.state.status === 'initializing') {
        this.state = {
          ...this.state,
          loadingStage: undefined,
          itemsLoaded: undefined,
          itemsTotal: undefined,
          currentAsset: undefined,
        };
        this.emitState();
      }
    };

    mgr.onError = (url) => {
      prevOnError?.(url);
    };

    this.restoreLoadingHooks = () => {
      mgr.onStart = prevOnStart;
      mgr.onProgress = prevOnProgress;
      mgr.onLoad = prevOnLoad;
      mgr.onError = prevOnError;
    };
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
    void this.teardownActiveExecution({ preserveError: true, suppressEmit: true });
    this.state = {
      status: 'failed',
      entryFile,
      errorMessage: err instanceof Error ? err.message : String(err),
    };
    this.emitState();
  }

  private emitState(): void {
    this.events.emit('world:status', this.getState());
  }
}
