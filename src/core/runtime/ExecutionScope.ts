import * as THREE from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { NoveraRuntimeContext } from '../../extensions/ExtensionTypes';

export type ExecutionLifecycleState =
  | 'idle'
  | 'initializing'
  | 'running'
  | 'stopping'
  | 'failed';

export type ExecutionOwnerKind = 'world' | 'extension';

export interface ExecutionViewportAdapter {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  readonly controls: OrbitControls;
  setActiveTaggingExtension?: (id: string | null) => void;
  getActiveTaggingExtension?: () => string | null;
  registerUpdate: (
    extensionId: string,
    fn: (delta: number, elapsed: number) => void,
    onError: (err: unknown) => void,
  ) => () => void;
  removeUpdatesForExtension: (extensionId: string) => void;
  requestRender: () => void;
  notifySceneUpdated?: () => void;
  notifyWorldStopped?: () => void;
}

export interface ExecutionScopeOptions {
  ownerId: string;
  kind: ExecutionOwnerKind;
  viewport: ExecutionViewportAdapter;
  files: Readonly<Record<string, string>>;
  onUpdateError: (err: unknown) => void;
  disposeObjectResources: (root: THREE.Object3D) => void;
}

interface TrackedEventListener {
  target: EventTarget | { removeEventListener: (type: string, fn: EventListenerOrEventListenerObject, opts?: unknown) => void };
  type: string;
  listener: EventListenerOrEventListenerObject;
  options?: boolean | AddEventListenerOptions;
}

interface TrackedSceneListener {
  type: string;
  listener: (event: unknown) => void;
}

interface SceneEnvironmentSnapshot {
  captured: boolean;
  prevValue: unknown;
  assignedValue: unknown;
}

let nextExecutionCounter = 1;

function createExecutionId(ownerId: string): string {
  return `exec_${ownerId}_${nextExecutionCounter++}_${Date.now().toString(36)}`;
}

function tagSubtreeOwnership(
  obj: THREE.Object3D,
  executionId: string,
  ownerId: string,
  kind: ExecutionOwnerKind,
): void {
  obj.traverse((node) => {
    if (node.userData?.__noveraCoreHelper) return;
    node.userData.__noveraExecutionId = executionId;
    node.userData.__noveraExtensionId = ownerId;
    if (kind === 'world') {
      node.userData.__noveraWorldOwned = true;
    }
  });
}

function isTextureLike(val: unknown): val is THREE.Texture {
  return Boolean(val && typeof val === 'object' && 'isTexture' in val && (val as THREE.Texture).isTexture);
}

/**
 * Isolated execution ownership boundary for a single World run or Extension activation.
 *
 * Responsibilities:
 * - Passes genuine JavaScript + native Three.js to user modules (zero proprietary scene DSL).
 * - Attributes every scene object, animation mixer, render target, rAF loop, timer, interval,
 *   DOM/scene/controls event listener, observer, and WebSocket created synchronously or
 *   asynchronously by this execution to `executionId`.
 * - Immediately neutralizes post-abort async callbacks and cleanly removes/disposes all
 *   execution-owned resources on `dispose()` without harming the shared host runtime or
 *   other independent extensions.
 */
export class ExecutionScope {
  readonly executionId: string;
  readonly ownerId: string;
  readonly kind: ExecutionOwnerKind;

  private readonly viewport: ExecutionViewportAdapter;
  private readonly onUpdateError: (err: unknown) => void;
  private readonly disposeObjectResources: (root: THREE.Object3D) => void;

  private aborted = false;
  private disposed = false;
  private abortWaiters: Array<() => void> = [];

  private ownedRootObjects = new Set<THREE.Object3D>();
  private updateUnsubs: Array<() => void> = [];
  private animationLoopUnsub: (() => void) | null = null;
  private customDisposers: Array<() => void> = [];
  private rafIds = new Set<number>();
  private timeoutIds = new Set<ReturnType<typeof setTimeout>>();
  private intervalIds = new Set<ReturnType<typeof setInterval>>();
  private domListeners: TrackedEventListener[] = [];
  private sceneListeners: TrackedSceneListener[] = [];
  private observers: Array<{ disconnect: () => void }> = [];
  private sockets = new Set<{ close: (code?: number, reason?: string) => void; readyState?: number }>();
  private mixers = new Set<THREE.AnimationMixer>();
  private renderTargets = new Set<THREE.WebGLRenderTarget>();

  private backgroundSnapshot: SceneEnvironmentSnapshot = {
    captured: false,
    prevValue: null,
    assignedValue: undefined,
  };
  private fogSnapshot: SceneEnvironmentSnapshot = {
    captured: false,
    prevValue: null,
    assignedValue: undefined,
  };
  private environmentSnapshot: SceneEnvironmentSnapshot = {
    captured: false,
    prevValue: null,
    assignedValue: undefined,
  };

  readonly ctx: NoveraRuntimeContext;
  readonly scopedGlobals: Record<string, unknown>;

  constructor(options: ExecutionScopeOptions) {
    this.executionId = createExecutionId(options.ownerId);
    this.ownerId = options.ownerId;
    this.kind = options.kind;
    this.viewport = options.viewport;
    this.onUpdateError = options.onUpdateError;
    this.disposeObjectResources = options.disposeObjectResources;

    const scopedThree = this.createScopedThree();
    const scopedScene = this.createScopedScene();
    const scopedRenderer = this.createScopedRenderer();
    const scopedControls = this.createScopedControls();

    this.ctx = {
      THREE: scopedThree,
      scene: scopedScene,
      camera: this.viewport.camera,
      renderer: scopedRenderer,
      controls: scopedControls,
      files: options.files,
      onUpdate: (fn) => {
        if (this.aborted) return () => {};
        const guardedFn = (delta: number, elapsed: number) => {
          if (this.aborted) return;
          fn(delta, elapsed);
        };
        const unsub = this.viewport.registerUpdate(this.ownerId, guardedFn, (err) => {
          if (this.aborted) return;
          this.onUpdateError(err);
        });
        this.updateUnsubs.push(unsub);
        return () => {
          unsub();
          const idx = this.updateUnsubs.indexOf(unsub);
          if (idx >= 0) this.updateUnsubs.splice(idx, 1);
        };
      },
      onDispose: (fn) => {
        if (typeof fn !== 'function') return;
        if (this.aborted) {
          try {
            fn();
          } catch {
            // ignore late cleanup errors
          }
          return;
        }
        this.customDisposers.push(fn);
      },
    };

    this.scopedGlobals = this.createScopedGlobals();
  }

  isAborted(): boolean {
    return this.aborted;
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  markAbort(): void {
    if (this.aborted) return;
    this.aborted = true;
    const waiters = this.abortWaiters;
    this.abortWaiters = [];
    for (const resolve of waiters) {
      try {
        resolve();
      } catch {
        // ignore
      }
    }
  }

  waitForAbort(): Promise<void> {
    if (this.aborted) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.abortWaiters.push(resolve);
    });
  }

  private createScopedThree(): typeof THREE {
    const scope = this;
    const baseThree = { ...THREE } as Record<string, unknown>;

    const BaseAnimationMixer = THREE.AnimationMixer;
    class ScopedAnimationMixer extends BaseAnimationMixer {
      constructor(root: THREE.Object3D | THREE.AnimationObjectGroup) {
        super(root);
        if (!scope.aborted) {
          scope.mixers.add(this);
        }
      }
    }

    const BaseWebGLRenderTarget = THREE.WebGLRenderTarget;
    class ScopedWebGLRenderTarget extends BaseWebGLRenderTarget {
      constructor(width?: number, height?: number, options?: THREE.RenderTargetOptions) {
        super(width, height, options);
        if (!scope.aborted) {
          scope.renderTargets.add(this);
        }
      }
    }

    baseThree.AnimationMixer = ScopedAnimationMixer;
    baseThree.WebGLRenderTarget = ScopedWebGLRenderTarget;
    return baseThree as unknown as typeof THREE;
  }

  private createScopedScene(): THREE.Scene {
    const scope = this;
    const realScene = this.viewport.scene;

    return new Proxy(realScene, {
      get(target, prop, receiver) {
        if (prop === 'add') {
          return (...objects: THREE.Object3D[]) => {
            if (scope.aborted) return receiver;
            for (const obj of objects) {
              if (!obj || typeof obj !== 'object') continue;
              tagSubtreeOwnership(obj, scope.executionId, scope.ownerId, scope.kind);
              scope.ownedRootObjects.add(obj);
            }
            const prevExt = scope.viewport.getActiveTaggingExtension?.() ?? null;
            scope.viewport.setActiveTaggingExtension?.(scope.ownerId);
            try {
              realScene.add(...objects);
            } finally {
              scope.viewport.setActiveTaggingExtension?.(prevExt);
            }
            return receiver;
          };
        }

        if (prop === 'attach') {
          return (object: THREE.Object3D) => {
            if (scope.aborted) return receiver;
            if (object && typeof object === 'object') {
              tagSubtreeOwnership(object, scope.executionId, scope.ownerId, scope.kind);
              scope.ownedRootObjects.add(object);
            }
            const prevExt = scope.viewport.getActiveTaggingExtension?.() ?? null;
            scope.viewport.setActiveTaggingExtension?.(scope.ownerId);
            try {
              realScene.attach(object);
            } finally {
              scope.viewport.setActiveTaggingExtension?.(prevExt);
            }
            return receiver;
          };
        }

        if (prop === 'remove') {
          return (...objects: THREE.Object3D[]) => {
            for (const obj of objects) {
              scope.ownedRootObjects.delete(obj);
            }
            realScene.remove(...objects);
            return receiver;
          };
        }

        if (prop === 'clear') {
          // Never allow one execution to wipe objects belonging to other extensions or core helpers
          return () => {
            if (scope.aborted) return receiver;
            for (const obj of Array.from(scope.ownedRootObjects)) {
              realScene.remove(obj);
              scope.ownedRootObjects.delete(obj);
            }
            return receiver;
          };
        }

        if (prop === 'addEventListener') {
          return (type: string, listener: (event: unknown) => void) => {
            if (scope.aborted || typeof listener !== 'function') return;
            const wrapped = (ev: unknown) => {
              if (scope.aborted) return;
              listener(ev);
            };
            scope.sceneListeners.push({ type, listener: wrapped });
            (realScene as unknown as { addEventListener: (t: string, l: (e: unknown) => void) => void }).addEventListener(
              type,
              wrapped,
            );
          };
        }

        if (prop === 'removeEventListener') {
          return (type: string, listener: (event: unknown) => void) => {
            (
              realScene as unknown as {
                removeEventListener: (t: string, l: (e: unknown) => void) => void;
              }
            ).removeEventListener(type, listener);
          };
        }

        const val = Reflect.get(target, prop, target);
        return typeof val === 'function' ? val.bind(target) : val;
      },

      set(target, prop, value) {
        if (scope.aborted) return true;
        if (prop === 'background') {
          if (!scope.backgroundSnapshot.captured) {
            scope.backgroundSnapshot.captured = true;
            scope.backgroundSnapshot.prevValue = target.background;
          }
          scope.backgroundSnapshot.assignedValue = value;
        } else if (prop === 'fog') {
          if (!scope.fogSnapshot.captured) {
            scope.fogSnapshot.captured = true;
            scope.fogSnapshot.prevValue = target.fog;
          }
          scope.fogSnapshot.assignedValue = value;
        } else if (prop === 'environment') {
          if (!scope.environmentSnapshot.captured) {
            scope.environmentSnapshot.captured = true;
            scope.environmentSnapshot.prevValue = target.environment;
          }
          scope.environmentSnapshot.assignedValue = value;
        }
        return Reflect.set(target, prop, value, target);
      },
    });
  }

  private wrapEventTarget<T extends object>(targetObj: T, guardMethods: string[] = []): T {
    const scope = this;
    const listenerMap = new WeakMap<
      EventListenerOrEventListenerObject,
      Map<string, EventListenerOrEventListenerObject>
    >();

    return new Proxy(targetObj, {
      get(target, prop) {
        if (typeof prop === 'string' && guardMethods.includes(prop)) {
          return () => {
            // Shared host lifecycle methods (e.g. renderer.dispose, controls.dispose) are managed by NOVERA.
          };
        }

        if (prop === 'addEventListener') {
          return (
            type: string,
            listener: EventListenerOrEventListenerObject | null,
            options?: boolean | AddEventListenerOptions,
          ) => {
            if (scope.aborted || !listener) return;
            const wrapped: EventListenerOrEventListenerObject =
              typeof listener === 'function'
                ? (ev: Event) => {
                    if (scope.aborted) return;
                    listener(ev);
                  }
                : {
                    handleEvent: (ev: Event) => {
                      if (scope.aborted) return;
                      listener.handleEvent(ev);
                    },
                  };

            let byType = listenerMap.get(listener);
            if (!byType) {
              byType = new Map();
              listenerMap.set(listener, byType);
            }
            byType.set(type, wrapped);

            const et = target as unknown as EventTarget;
            if (typeof et.addEventListener === 'function') {
              et.addEventListener(type, wrapped, options);
              scope.domListeners.push({ target: et, type, listener: wrapped, options });
            }
          };
        }

        if (prop === 'removeEventListener') {
          return (
            type: string,
            listener: EventListenerOrEventListenerObject | null,
            options?: boolean | EventListenerOptions,
          ) => {
            if (!listener) return;
            const wrapped = listenerMap.get(listener)?.get(type) ?? listener;
            const et = target as unknown as EventTarget;
            if (typeof et.removeEventListener === 'function') {
              et.removeEventListener(type, wrapped, options);
            }
          };
        }

        const val = Reflect.get(target, prop, target);
        return typeof val === 'function' ? val.bind(target) : val;
      },
    });
  }

  private createScopedRenderer(): THREE.WebGLRenderer {
    const realRenderer = this.viewport.renderer;
    if (!realRenderer || typeof realRenderer !== 'object') {
      return realRenderer;
    }
    const scope = this;
    const domEl = (realRenderer as { domElement?: HTMLElement }).domElement;
    const wrappedDom = domEl && typeof domEl === 'object' ? this.wrapEventTarget(domEl) : domEl;

    return new Proxy(realRenderer, {
      get(target, prop) {
        if (prop === 'domElement') return wrappedDom;
        if (prop === 'dispose' || prop === 'forceContextLoss') {
          return () => {};
        }
        if (prop === 'setAnimationLoop') {
          // Route user setAnimationLoop safely through onUpdate so Stop terminates it cleanly
          return (cb: ((time: number) => void) | null) => {
            if (scope.animationLoopUnsub) {
              scope.animationLoopUnsub();
              scope.animationLoopUnsub = null;
            }
            if (scope.aborted || !cb) return;
            scope.animationLoopUnsub = scope.ctx.onUpdate((_dt, elapsed) => {
              cb(elapsed * 1000);
            });
          };
        }
        const val = Reflect.get(target, prop, target);
        return typeof val === 'function' ? val.bind(target) : val;
      },
    });
  }

  private createScopedControls(): OrbitControls {
    const realControls = this.viewport.controls;
    if (!realControls || typeof realControls !== 'object') {
      return realControls;
    }
    return this.wrapEventTarget(realControls, ['dispose']);
  }

  private createScopedGlobals(): Record<string, unknown> {
    const scope = this;

    const scopedRaf = (cb: FrameRequestCallback): number => {
      if (scope.aborted || typeof globalThis.requestAnimationFrame !== 'function') return 0;
      let id = 0;
      id = globalThis.requestAnimationFrame((ts) => {
        scope.rafIds.delete(id);
        if (scope.aborted) return;
        cb(ts);
      });
      scope.rafIds.add(id);
      return id;
    };

    const scopedCancelRaf = (id: number): void => {
      scope.rafIds.delete(id);
      if (typeof globalThis.cancelAnimationFrame === 'function') {
        globalThis.cancelAnimationFrame(id);
      }
    };

    const scopedSetTimeout = (
      handler: TimerHandler,
      timeout?: number,
      ...args: unknown[]
    ): ReturnType<typeof setTimeout> => {
      if (scope.aborted) return 0 as unknown as ReturnType<typeof setTimeout>;
      const id = globalThis.setTimeout(() => {
        scope.timeoutIds.delete(id);
        if (scope.aborted) return;
        if (typeof handler === 'function') {
          (handler as (...a: unknown[]) => void)(...args);
        }
      }, timeout);
      scope.timeoutIds.add(id);
      return id;
    };

    const scopedClearTimeout = (id: ReturnType<typeof setTimeout> | number | undefined): void => {
      if (id === undefined) return;
      scope.timeoutIds.delete(id as ReturnType<typeof setTimeout>);
      globalThis.clearTimeout(id as ReturnType<typeof setTimeout>);
    };

    const scopedSetInterval = (
      handler: TimerHandler,
      timeout?: number,
      ...args: unknown[]
    ): ReturnType<typeof setInterval> => {
      if (scope.aborted) return 0 as unknown as ReturnType<typeof setInterval>;
      const id = globalThis.setInterval(() => {
        if (scope.aborted) {
          globalThis.clearInterval(id);
          scope.intervalIds.delete(id);
          return;
        }
        if (typeof handler === 'function') {
          (handler as (...a: unknown[]) => void)(...args);
        }
      }, timeout);
      scope.intervalIds.add(id);
      return id;
    };

    const scopedClearInterval = (id: ReturnType<typeof setInterval> | number | undefined): void => {
      if (id === undefined) return;
      scope.intervalIds.delete(id as ReturnType<typeof setInterval>);
      globalThis.clearInterval(id as ReturnType<typeof setInterval>);
    };

    const createScopedObserver = <
      T extends {
        disconnect: () => void;
        observe: (...args: never[]) => void;
        unobserve?: (...args: never[]) => void;
        takeRecords?: () => unknown[];
      },
    >(
      BaseCtor: (new (cb: (...args: never[]) => void) => T) | undefined,
    ) => {
      if (typeof BaseCtor !== 'function') return BaseCtor;
      const ConcreteCtor = BaseCtor;
      return class ScopedObserver {
        private inner: T | null = null;
        constructor(cb: (...args: unknown[]) => void) {
          if (scope.aborted) return;
          const wrapped = (...args: unknown[]) => {
            if (scope.aborted) return;
            cb(...args);
          };
          this.inner = new ConcreteCtor(wrapped as (...args: never[]) => void);
          scope.observers.push(this);
        }
        observe(...args: unknown[]) {
          if (scope.aborted || !this.inner) return;
          (this.inner.observe as (...a: unknown[]) => void)(...args);
        }
        unobserve(...args: unknown[]) {
          if (!this.inner?.unobserve) return;
          (this.inner.unobserve as (...a: unknown[]) => void)(...args);
        }
        takeRecords() {
          return this.inner?.takeRecords ? this.inner.takeRecords() : [];
        }
        disconnect() {
          this.inner?.disconnect();
        }
      };
    };

    const BaseWebSocket = typeof globalThis.WebSocket === 'function' ? globalThis.WebSocket : undefined;
    const ScopedWebSocket = BaseWebSocket
      ? class extends BaseWebSocket {
          constructor(url: string | URL, protocols?: string | string[]) {
            super(url, protocols);
            if (scope.aborted) {
              try {
                this.close();
              } catch {
                // ignore
              }
              return;
            }
            scope.sockets.add(this);
          }
        }
      : undefined;

    const wrapGlobalWindowOrDoc = <T extends object>(rawObj: T | undefined): T | undefined => {
      if (!rawObj || typeof rawObj !== 'object') return rawObj;
      const baseWrapped = scope.wrapEventTarget(rawObj);
      return new Proxy(baseWrapped, {
        get(target, prop) {
          if (prop === 'requestAnimationFrame') return scopedRaf;
          if (prop === 'cancelAnimationFrame') return scopedCancelRaf;
          if (prop === 'setTimeout') return scopedSetTimeout;
          if (prop === 'clearTimeout') return scopedClearTimeout;
          if (prop === 'setInterval') return scopedSetInterval;
          if (prop === 'clearInterval') return scopedClearInterval;
          return Reflect.get(target, prop, target);
        },
      });
    };

    return {
      requestAnimationFrame: scopedRaf,
      cancelAnimationFrame: scopedCancelRaf,
      setTimeout: scopedSetTimeout,
      clearTimeout: scopedClearTimeout,
      setInterval: scopedSetInterval,
      clearInterval: scopedClearInterval,
      ResizeObserver: createScopedObserver(
        typeof globalThis.ResizeObserver === 'function'
          ? (globalThis.ResizeObserver as unknown as new (cb: () => void) => {
              disconnect: () => void;
              observe: () => void;
            })
          : undefined,
      ),
      MutationObserver: createScopedObserver(
        typeof globalThis.MutationObserver === 'function'
          ? (globalThis.MutationObserver as unknown as new (cb: () => void) => {
              disconnect: () => void;
              observe: () => void;
            })
          : undefined,
      ),
      IntersectionObserver: createScopedObserver(
        typeof globalThis.IntersectionObserver === 'function'
          ? (globalThis.IntersectionObserver as unknown as new (cb: () => void) => {
              disconnect: () => void;
              observe: () => void;
            })
          : undefined,
      ),
      ...(ScopedWebSocket ? { WebSocket: ScopedWebSocket } : {}),
      ...(typeof window !== 'undefined' ? { window: wrapGlobalWindowOrDoc(window) } : {}),
      ...(typeof document !== 'undefined' ? { document: wrapGlobalWindowOrDoc(document) } : {}),
    };
  }

  /**
   * Terminates every loop, timer, listener, observer, socket, mixer, render target,
   * custom disposal callback, and scene object created by this execution.
   */
  dispose(options: { cleanupSceneObjects?: boolean } = {}): void {
    this.markAbort();
    if (this.disposed) return;
    this.disposed = true;

    const cleanupScene = options.cleanupSceneObjects ?? true;

    // 1. Stop viewport update callbacks owned by this execution
    this.animationLoopUnsub = null;
    for (const unsub of this.updateUnsubs) {
      try {
        unsub();
      } catch {
        // ignore
      }
    }
    this.updateUnsubs = [];
    this.viewport.removeUpdatesForExtension(this.ownerId);

    // 2. Cancel all requestAnimationFrame loops, timeouts, and intervals
    for (const id of this.rafIds) {
      try {
        globalThis.cancelAnimationFrame?.(id);
      } catch {
        // ignore
      }
    }
    this.rafIds.clear();

    for (const id of this.timeoutIds) {
      try {
        globalThis.clearTimeout(id);
      } catch {
        // ignore
      }
    }
    this.timeoutIds.clear();

    for (const id of this.intervalIds) {
      try {
        globalThis.clearInterval(id);
      } catch {
        // ignore
      }
    }
    this.intervalIds.clear();

    // 3. Remove tracked DOM, window, document, canvas, controls, and scene listeners
    for (const entry of this.domListeners) {
      try {
        entry.target.removeEventListener(entry.type, entry.listener, entry.options);
      } catch {
        // ignore
      }
    }
    this.domListeners = [];

    const sceneTarget = this.viewport.scene as unknown as {
      removeEventListener: (type: string, listener: (ev: unknown) => void) => void;
    };
    for (const sl of this.sceneListeners) {
      try {
        sceneTarget.removeEventListener(sl.type, sl.listener);
      } catch {
        // ignore
      }
    }
    this.sceneListeners = [];

    // 4. Disconnect observers & close sockets
    for (const obs of this.observers) {
      try {
        obs.disconnect();
      } catch {
        // ignore
      }
    }
    this.observers = [];

    for (const sock of this.sockets) {
      try {
        sock.close(1000, 'Execution stopped');
      } catch {
        // ignore
      }
    }
    this.sockets.clear();

    // 5. Stop & uncache AnimationMixers; dispose WebGLRenderTargets
    for (const mixer of this.mixers) {
      try {
        mixer.stopAllAction();
        const root = mixer.getRoot?.();
        if (root) mixer.uncacheRoot(root);
      } catch {
        // ignore
      }
    }
    this.mixers.clear();

    for (const rt of this.renderTargets) {
      try {
        rt.dispose();
      } catch {
        // ignore
      }
    }
    this.renderTargets.clear();

    // 6. Run user-registered onDispose callbacks
    for (const fn of this.customDisposers) {
      try {
        fn();
      } catch (err) {
        console.error(`[ExecutionScope:${this.ownerId}] onDispose error:`, err);
      }
    }
    this.customDisposers = [];

    // 7. Remove and dispose all scene objects owned by this execution
    if (cleanupScene) {
      const realScene = this.viewport.scene;
      const toCleanup = new Set<THREE.Object3D>();

      for (const obj of this.ownedRootObjects) {
        toCleanup.add(obj);
      }
      for (const child of realScene.children) {
        if (child.userData?.__noveraCoreHelper) continue;
        if (
          child.userData?.__noveraExecutionId === this.executionId ||
          (this.kind === 'world' && child.userData?.__noveraWorldOwned === true) ||
          (this.kind === 'extension' && child.userData?.__noveraExtensionId === this.ownerId)
        ) {
          toCleanup.add(child);
        }
      }

      for (const obj of toCleanup) {
        try {
          if (obj.parent) {
            obj.parent.remove(obj);
          } else {
            realScene.remove(obj);
          }
          this.disposeObjectResources(obj);
        } catch (err) {
          console.error(`[ExecutionScope:${this.ownerId}] object dispose error:`, err);
        }
      }
    }
    this.ownedRootObjects.clear();

    // 8. Restore scene background / fog / environment if modified by this execution
    const realScene = this.viewport.scene;
    if (this.fogSnapshot.captured) {
      if (realScene.fog === this.fogSnapshot.assignedValue) {
        realScene.fog =
          (this.fogSnapshot.prevValue as THREE.Fog | THREE.FogExp2 | null) ?? null;
      }
    }
    if (this.backgroundSnapshot.captured) {
      const assignedBg = this.backgroundSnapshot.assignedValue;
      if (realScene.background === assignedBg) {
        realScene.background =
          (this.backgroundSnapshot.prevValue as THREE.Color | THREE.Texture | null) ?? null;
      }
      if (isTextureLike(assignedBg) && assignedBg !== this.backgroundSnapshot.prevValue) {
        try {
          assignedBg.dispose();
        } catch {
          // ignore
        }
      }
    }
    if (this.environmentSnapshot.captured) {
      const assignedEnv = this.environmentSnapshot.assignedValue;
      if (realScene.environment === assignedEnv) {
        realScene.environment = (this.environmentSnapshot.prevValue as THREE.Texture | null) ?? null;
      }
      if (isTextureLike(assignedEnv) && assignedEnv !== this.environmentSnapshot.prevValue) {
        try {
          assignedEnv.dispose();
        } catch {
          // ignore
        }
      }
    }
  }
}
