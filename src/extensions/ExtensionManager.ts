import { TypedEventEmitter } from '../core/events/TypedEventEmitter';
import {
  ExecutionScope,
  type ExecutionViewportAdapter,
} from '../core/runtime/ExecutionScope';
import { disposeObject3DResources, type NoveraViewport } from '../core/runtime/NoveraViewport';
import {
  compileExtensionFiles,
  compileExtensionFilesAsync,
  validateManifest,
  type CompiledExtensionModule,
} from './ExtensionRunner';
import { normalizeExtensionWorkspace } from './extensionWorkspaceLogic';
import type {
  ExtensionFile,
  ExtensionManifest,
  ExtensionRecord,
  ExtensionStatus,
  ExtensionVersionSnapshot,
  StoredExtension,
} from './ExtensionTypes';

export interface ExtensionManagerEvents extends Record<string, unknown> {
  'extensions:changed': ExtensionRecord[];
}

interface ManagedEntry {
  manifest: ExtensionManifest;
  files: Record<string, ExtensionFile>;
  folders: string[];
  versions: ExtensionVersionSnapshot[];
  status: ExtensionStatus;
  errorMessage?: string;
  updatedAt: number;
  compiled?: CompiledExtensionModule;
  activeScope?: ExecutionScope;
  opSeq: number;
}

/**
 * Manages extension lifecycle, multi-file & multi-folder workspaces, versions,
 * strict ExecutionScope isolation, and deterministic Stop/Deactivate cleanup.
 */
export class ExtensionManager {
  readonly events = new TypedEventEmitter<ExtensionManagerEvents>();

  private entries = new Map<string, ManagedEntry>();
  private viewport: NoveraViewport;

  constructor(viewport: NoveraViewport) {
    this.viewport = viewport;
  }

  installOrReplace(pkg: StoredExtension): { ok: boolean; error?: string } {
    const check = validateManifest(pkg.manifest);
    if (!check.valid) {
      return { ok: false, error: check.errors.join('; ') };
    }

    const id = pkg.manifest.id.trim();
    const prev = this.entries.get(id);
    if (prev) {
      prev.opSeq++;
      this.teardownEntrySync(id, prev);
    }

    const norm = normalizeExtensionWorkspace(pkg.files, pkg.folders ?? [], pkg.manifest.entry);
    const cleanManifest: ExtensionManifest = {
      ...structuredClone(pkg.manifest),
      id,
      entry: norm.entry,
    };
    const mergedVersions = mergeVersions(
      prev?.versions ?? [],
      pkg.versions,
      cleanManifest,
      norm.files,
      norm.folders,
    );

    const entry: ManagedEntry = {
      manifest: cleanManifest,
      files: structuredClone(norm.files),
      folders: norm.folders.slice(),
      versions: mergedVersions,
      status: 'installed',
      updatedAt: pkg.updatedAt || Date.now(),
      opSeq: (prev?.opSeq ?? 0) + 1,
    };

    const compiled = compileExtensionFiles(entry.manifest, entry.files);
    if (!compiled.ok) {
      entry.status = 'failed';
      entry.errorMessage = compiled.error;
      this.entries.set(id, entry);
      this.emitChanged();
      return { ok: false, error: compiled.error };
    }

    entry.compiled = compiled.module;
    this.entries.set(id, entry);
    this.emitChanged();
    return { ok: true };
  }

  async activate(id: string): Promise<{ ok: boolean; error?: string }> {
    const entry = this.entries.get(id);
    if (!entry) return { ok: false, error: `Extension "${id}" not found.` };
    if (entry.status === 'running' && entry.activeScope && !entry.activeScope.isAborted()) {
      return { ok: true };
    }

    const seq = ++entry.opSeq;
    await this.teardownEntryAsync(id, entry);
    if (seq !== entry.opSeq || this.entries.get(id) !== entry) {
      return { ok: false, error: `Extension "${id}" activation superseded.` };
    }

    entry.status = 'initializing';
    entry.errorMessage = undefined;
    this.emitChanged();

    const compiled = await compileExtensionFilesAsync(entry.manifest, entry.files);
    if (seq !== entry.opSeq || this.entries.get(id) !== entry) {
      if (compiled.ok) compiled.module.dispose?.();
      return { ok: false, error: `Extension "${id}" activation cancelled.` };
    }

    if (!compiled.ok) {
      entry.status = 'failed';
      entry.errorMessage = compiled.error;
      this.emitChanged();
      return { ok: false, error: compiled.error };
    }

    const filesMap: Record<string, string> = {};
    for (const [path, file] of Object.entries(entry.files)) {
      filesMap[path] = file.content;
    }

    const scope = new ExecutionScope({
      ownerId: id,
      kind: 'extension',
      viewport: this.viewport as unknown as ExecutionViewportAdapter,
      files: Object.freeze(filesMap),
      onUpdateError: (err) => {
        if (seq !== entry.opSeq || this.entries.get(id) !== entry) return;
        this.handleRuntimeError(id, err);
      },
      disposeObjectResources: disposeObject3DResources,
    });

    entry.compiled = compiled.module;
    entry.activeScope = scope;

    try {
      this.viewport.setActiveTaggingExtension(id);
      const activatePromise = Promise.resolve().then(() =>
        compiled.module.activate(scope.ctx, {
          isAborted: () => scope.isAborted() || seq !== entry.opSeq || this.entries.get(id) !== entry,
          scopedGlobals: scope.scopedGlobals,
        }),
      );
      activatePromise.catch(() => {
        // Prevent unhandled rejection if activate rejects after disable/remove won the race
      });
      await Promise.race([activatePromise, scope.waitForAbort()]);
      this.viewport.setActiveTaggingExtension(null);

      if (seq !== entry.opSeq || scope.isAborted() || this.entries.get(id) !== entry) {
        this.teardownEntrySync(id, entry);
        return { ok: false, error: `Extension "${id}" activation cancelled.` };
      }

      entry.status = 'running';
      entry.errorMessage = undefined;
      (this.viewport as { notifySceneUpdated?: () => void }).notifySceneUpdated?.();
      this.viewport.requestRender();
      this.emitChanged();
      return { ok: true };
    } catch (err) {
      this.viewport.setActiveTaggingExtension(null);
      if (seq !== entry.opSeq || scope.isAborted() || this.entries.get(id) !== entry) {
        this.teardownEntrySync(id, entry);
        return { ok: false, error: `Extension "${id}" activation cancelled.` };
      }
      this.teardownEntrySync(id, entry);
      const message = err instanceof Error ? err.message : String(err);
      entry.status = 'failed';
      entry.errorMessage = message;
      this.emitChanged();
      return { ok: false, error: message };
    }
  }

  async disable(id: string): Promise<boolean> {
    const entry = this.entries.get(id);
    if (!entry) return false;

    const seq = ++entry.opSeq;
    entry.activeScope?.markAbort();

    const hadRuntime =
      entry.status === 'running' ||
      entry.status === 'initializing' ||
      entry.status === 'stopping' ||
      Boolean(entry.activeScope);

    if (hadRuntime) {
      entry.status = 'stopping';
      this.emitChanged();
    }

    await this.teardownEntryAsync(id, entry);

    if (seq !== entry.opSeq || this.entries.get(id) !== entry) {
      return true;
    }

    entry.status = 'disabled';
    entry.errorMessage = undefined;
    (this.viewport as { notifyWorldStopped?: () => void }).notifyWorldStopped?.();
    this.viewport.requestRender();
    this.emitChanged();
    return true;
  }

  async reload(id: string): Promise<{ ok: boolean; error?: string }> {
    const entry = this.entries.get(id);
    if (!entry) return { ok: false, error: `Extension "${id}" not found.` };
    await this.disable(id);
    return this.activate(id);
  }

  async remove(id: string): Promise<boolean> {
    const entry = this.entries.get(id);
    if (!entry) return false;
    entry.opSeq++;
    entry.activeScope?.markAbort();
    await this.teardownEntryAsync(id, entry);
    this.entries.delete(id);
    (this.viewport as { notifyWorldStopped?: () => void }).notifyWorldStopped?.();
    this.viewport.requestRender();
    this.emitChanged();
    return true;
  }

  async updateManifestAndFiles(
    id: string,
    manifest: ExtensionManifest,
    files: Record<string, ExtensionFile>,
    options: { runAfter?: boolean; saveVersion?: boolean; folders?: string[] } = {},
  ): Promise<{ ok: boolean; error?: string }> {
    const entry = this.entries.get(id);
    if (!entry) return { ok: false, error: `Extension "${id}" not found.` };

    const norm = normalizeExtensionWorkspace(
      files,
      options.folders ?? entry.folders,
      manifest.entry,
    );
    const cleanManifest: ExtensionManifest = {
      ...structuredClone(manifest),
      entry: norm.entry,
    };

    const check = validateManifest(cleanManifest);
    if (!check.valid) {
      await this.disable(id);
      entry.status = 'failed';
      entry.errorMessage = check.errors.join('; ');
      this.emitChanged();
      return { ok: false, error: entry.errorMessage };
    }

    const wasActive = entry.status === 'running' || entry.status === 'initializing';
    const compiled = await compileExtensionFilesAsync(cleanManifest, norm.files);
    const now = Date.now();
    entry.manifest = cleanManifest;
    entry.files = structuredClone(norm.files);
    entry.folders = norm.folders.slice();
    entry.updatedAt = now;

    if (options.saveVersion) {
      entry.versions = upsertVersionSnapshot(
        entry.versions,
        cleanManifest,
        norm.files,
        norm.folders,
        now,
      );
    }

    if (!compiled.ok) {
      if (wasActive) {
        await this.disable(id);
      }
      entry.status = 'failed';
      entry.errorMessage = compiled.error;
      this.emitChanged();
      return { ok: false, error: compiled.error };
    }

    const shouldRun = options.runAfter ?? wasActive;
    if (shouldRun) {
      compiled.module.dispose?.();
      await this.disable(id);
      return this.activate(id);
    }

    entry.compiled?.dispose?.();
    entry.compiled = compiled.module;
    entry.errorMessage = undefined;
    if (entry.status === 'failed') {
      entry.status = 'disabled';
    }
    this.emitChanged();
    return { ok: true };
  }

  async switchVersion(id: string, version: string): Promise<{ ok: boolean; error?: string }> {
    const entry = this.entries.get(id);
    if (!entry) return { ok: false, error: `Extension "${id}" not found.` };
    const snap = entry.versions.find((v) => v.version === version);
    if (!snap) return { ok: false, error: `Version "${version}" not found.` };

    const wasActive = entry.status === 'running' || entry.status === 'initializing';
    return this.updateManifestAndFiles(
      id,
      structuredClone(snap.manifest),
      structuredClone(snap.files),
      {
        runAfter: wasActive,
        saveVersion: false,
        folders: snap.folders ? snap.folders.slice() : [],
      },
    );
  }

  getExtensions(): ExtensionRecord[] {
    return Array.from(this.entries.values()).map((e) => ({
      manifest: { ...e.manifest },
      files: { ...e.files },
      folders: e.folders.slice(),
      versions: e.versions.slice(),
      status: e.status,
      errorMessage: e.errorMessage,
      updatedAt: e.updatedAt,
    }));
  }

  getExtension(id: string): ExtensionRecord | null {
    const e = this.entries.get(id);
    if (!e) return null;
    return {
      manifest: { ...e.manifest },
      files: { ...e.files },
      folders: e.folders.slice(),
      versions: e.versions.slice(),
      status: e.status,
      errorMessage: e.errorMessage,
      updatedAt: e.updatedAt,
    };
  }

  toStoredPackage(id: string): StoredExtension | null {
    const e = this.entries.get(id);
    if (!e) return null;
    return {
      manifest: structuredClone(e.manifest),
      files: structuredClone(e.files),
      folders: e.folders.slice(),
      versions: structuredClone(e.versions),
      enabled: e.status === 'running' || e.status === 'initializing',
      updatedAt: e.updatedAt,
    };
  }

  getActiveExtensionIds(): Set<string> {
    const set = new Set<string>();
    for (const [id, entry] of this.entries.entries()) {
      if (entry.status === 'running' || entry.status === 'initializing') set.add(id);
    }
    return set;
  }

  clearAll(): void {
    for (const [id, entry] of this.entries.entries()) {
      entry.opSeq++;
      this.teardownEntrySync(id, entry);
    }
    this.entries.clear();
    this.emitChanged();
  }

  private handleRuntimeError(id: string, err: unknown): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.opSeq++;
    this.teardownEntrySync(id, entry);
    entry.status = 'failed';
    entry.errorMessage = err instanceof Error ? err.message : String(err);
    (this.viewport as { notifyWorldStopped?: () => void }).notifyWorldStopped?.();
    this.viewport.requestRender();
    this.emitChanged();
  }

  private async teardownEntryAsync(id: string, entry: ManagedEntry): Promise<void> {
    const scope = entry.activeScope;
    const compiled = entry.compiled;
    scope?.markAbort();
    entry.activeScope = undefined;

    if (compiled) {
      try {
        await compiled.deactivate?.();
      } catch (err) {
        console.error(`[ExtensionManager] deactivate error for "${id}":`, err);
      }
    }

    this.finishTeardown(id, scope, compiled);
  }

  private teardownEntrySync(id: string, entry: ManagedEntry): void {
    const scope = entry.activeScope;
    const compiled = entry.compiled;
    scope?.markAbort();
    entry.activeScope = undefined;

    if (compiled) {
      try {
        void compiled.deactivate?.();
      } catch {
        // ignore
      }
    }

    this.finishTeardown(id, scope, compiled);
  }

  private finishTeardown(
    id: string,
    scope: ExecutionScope | undefined,
    compiled: CompiledExtensionModule | undefined,
  ): void {
    this.viewport.removeUpdatesForExtension(id);
    if (scope) {
      scope.dispose({ cleanupSceneObjects: true });
    }
    try {
      compiled?.dispose?.();
    } catch (err) {
      console.error(`[ExtensionManager] session dispose error for "${id}":`, err);
    }

    // Safety sweep for any scene objects still tagged with this extension id
    const toRemove = this.viewport.scene.children.filter(
      (c) => !c.userData?.__noveraCoreHelper && c.userData?.__noveraExtensionId === id,
    );
    for (const obj of toRemove) {
      this.viewport.scene.remove(obj);
      disposeObject3DResources(obj);
    }

    if (this.viewport.getActiveTaggingExtension?.() === id) {
      this.viewport.setActiveTaggingExtension(null);
    }
  }

  private emitChanged(): void {
    this.events.emit('extensions:changed', this.getExtensions());
  }
}

function upsertVersionSnapshot(
  existing: ExtensionVersionSnapshot[],
  manifest: ExtensionManifest,
  files: Record<string, ExtensionFile>,
  folders: string[],
  savedAt: number,
): ExtensionVersionSnapshot[] {
  const filtered = existing.filter((v) => v.version !== manifest.version);
  filtered.unshift({
    version: manifest.version,
    manifest: structuredClone(manifest),
    files: structuredClone(files),
    folders: folders.slice(),
    savedAt,
  });
  return filtered.slice(0, 12);
}

function mergeVersions(
  prev: ExtensionVersionSnapshot[],
  incoming: ExtensionVersionSnapshot[],
  manifest: ExtensionManifest,
  files: Record<string, ExtensionFile>,
  folders: string[],
): ExtensionVersionSnapshot[] {
  const map = new Map<string, ExtensionVersionSnapshot>();
  for (const v of prev) map.set(v.version, structuredClone(v));
  for (const v of incoming) map.set(v.version, structuredClone(v));
  if (!map.has(manifest.version)) {
    map.set(manifest.version, {
      version: manifest.version,
      manifest: structuredClone(manifest),
      files: structuredClone(files),
      folders: folders.slice(),
      savedAt: Date.now(),
    });
  }
  return Array.from(map.values()).sort((a, b) => b.savedAt - a.savedAt);
}
