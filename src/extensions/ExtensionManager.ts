import * as THREE from 'three';
import { TypedEventEmitter } from '../core/events/TypedEventEmitter';
import type { NoveraViewport } from '../core/runtime/NoveraViewport';
import {
  compileExtensionFiles,
  compileExtensionFilesAsync,
  validateManifest,
  type CompiledExtensionModule,
} from './ExtensionRunner';
import type {
  ExtensionFile,
  ExtensionManifest,
  ExtensionRecord,
  ExtensionStatus,
  ExtensionVersionSnapshot,
  NoveraRuntimeContext,
  StoredExtension,
} from './ExtensionTypes';

export interface ExtensionManagerEvents extends Record<string, unknown> {
  'extensions:changed': ExtensionRecord[];
}

interface ManagedEntry {
  manifest: ExtensionManifest;
  files: Record<string, ExtensionFile>;
  versions: ExtensionVersionSnapshot[];
  status: ExtensionStatus;
  errorMessage?: string;
  updatedAt: number;
  compiled?: CompiledExtensionModule;
  disposers: Array<() => void>;
}

/**
 * Manages extension lifecycle, files, versions, execution, and error isolation.
 *
 * Guarantee (§9):
 * Disabling or removing an extension stops its update loops and runs its `onDispose`
 * callbacks, without automatically destroying scene objects unless the extension's own
 * disposal code explicitly removes them.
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

    const id = pkg.manifest.id;
    const prev = this.entries.get(id);
    const mergedVersions = mergeVersions(prev?.versions ?? [], pkg.versions, pkg.manifest, pkg.files);

    const entry: ManagedEntry = {
      manifest: structuredClone(pkg.manifest),
      files: structuredClone(pkg.files),
      versions: mergedVersions,
      status: 'installed',
      updatedAt: pkg.updatedAt || Date.now(),
      disposers: [],
    };

    const compiled = compileExtensionFiles(entry.manifest, entry.files);
    if (!compiled.ok) {
      entry.status = 'error';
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
    if (entry.status === 'active') return { ok: true };

    const compiled = await compileExtensionFilesAsync(entry.manifest, entry.files);
    if (!compiled.ok) {
      entry.status = 'error';
      entry.errorMessage = compiled.error;
      this.emitChanged();
      return { ok: false, error: compiled.error };
    }
    entry.compiled = compiled.module;

    const filesMap: Record<string, string> = {};
    for (const [path, file] of Object.entries(entry.files)) {
      filesMap[path] = file.content;
    }

    const ctx: NoveraRuntimeContext = {
      THREE,
      scene: this.viewport.scene,
      camera: this.viewport.camera,
      renderer: this.viewport.renderer,
      controls: this.viewport.controls,
      files: Object.freeze(filesMap),
      onUpdate: (fn) => {
        const unsub = this.viewport.registerUpdate(id, fn, (err) => {
          this.handleRuntimeError(id, err);
        });
        entry.disposers.push(unsub);
        return unsub;
      },
      onDispose: (fn) => {
        entry.disposers.push(fn);
      },
    };

    try {
      this.viewport.setActiveTaggingExtension(id);
      await compiled.module.activate(ctx);
      this.viewport.setActiveTaggingExtension(null);
      entry.status = 'active';
      entry.errorMessage = undefined;
      (this.viewport as { notifySceneUpdated?: () => void }).notifySceneUpdated?.();
      this.viewport.requestRender();
      this.emitChanged();
      return { ok: true };
    } catch (err) {
      this.viewport.setActiveTaggingExtension(null);
      this.runDisposers(id, entry);
      const message = err instanceof Error ? err.message : String(err);
      entry.status = 'error';
      entry.errorMessage = message;
      this.emitChanged();
      return { ok: false, error: message };
    }
  }

  async disable(id: string): Promise<boolean> {
    const entry = this.entries.get(id);
    if (!entry) return false;
    if (entry.status === 'disabled') return true;

    try {
      await entry.compiled?.deactivate?.();
    } catch (err) {
      console.error(`[ExtensionManager] deactivate error for "${id}":`, err);
    }

    this.runDisposers(id, entry);
    entry.status = 'disabled';
    entry.errorMessage = undefined;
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
    if (entry.status === 'active') {
      await this.disable(id);
    } else {
      this.runDisposers(id, entry);
    }
    this.entries.delete(id);
    this.emitChanged();
    return true;
  }

  async updateManifestAndFiles(
    id: string,
    manifest: ExtensionManifest,
    files: Record<string, ExtensionFile>,
    options: { runAfter?: boolean; saveVersion?: boolean } = {},
  ): Promise<{ ok: boolean; error?: string }> {
    const entry = this.entries.get(id);
    if (!entry) return { ok: false, error: `Extension "${id}" not found.` };

    const check = validateManifest(manifest);
    if (!check.valid) {
      entry.status = 'error';
      entry.errorMessage = check.errors.join('; ');
      this.emitChanged();
      return { ok: false, error: entry.errorMessage };
    }

    const compiled = await compileExtensionFilesAsync(manifest, files);
    const now = Date.now();
    entry.manifest = structuredClone(manifest);
    entry.files = structuredClone(files);
    entry.updatedAt = now;

    if (options.saveVersion) {
      entry.versions = upsertVersionSnapshot(entry.versions, manifest, files, now);
    }

    if (!compiled.ok) {
      if (entry.status === 'active') {
        await this.disable(id);
      }
      entry.status = 'error';
      entry.errorMessage = compiled.error;
      this.emitChanged();
      return { ok: false, error: compiled.error };
    }

    const shouldRun = options.runAfter ?? entry.status === 'active';
    if (shouldRun) {
      if (entry.status === 'active') {
        await this.disable(id);
      }
      return this.activate(id);
    }

    entry.compiled = compiled.module;
    entry.errorMessage = undefined;
    if (entry.status === 'error') {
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

    const wasActive = entry.status === 'active';
    return this.updateManifestAndFiles(
      id,
      structuredClone(snap.manifest),
      structuredClone(snap.files),
      { runAfter: wasActive, saveVersion: false },
    );
  }

  getExtensions(): ExtensionRecord[] {
    return Array.from(this.entries.values()).map((e) => ({
      manifest: { ...e.manifest },
      files: { ...e.files },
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
      versions: structuredClone(e.versions),
      enabled: e.status === 'active',
      updatedAt: e.updatedAt,
    };
  }

  getActiveExtensionIds(): Set<string> {
    const set = new Set<string>();
    for (const [id, entry] of this.entries.entries()) {
      if (entry.status === 'active') set.add(id);
    }
    return set;
  }

  clearAll(): void {
    for (const [id, entry] of this.entries.entries()) {
      this.runDisposers(id, entry);
    }
    this.entries.clear();
    this.emitChanged();
  }

  private handleRuntimeError(id: string, err: unknown): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.runDisposers(id, entry);
    entry.status = 'error';
    entry.errorMessage = err instanceof Error ? err.message : String(err);
    this.emitChanged();
  }

  private runDisposers(id: string, entry: ManagedEntry): void {
    this.viewport.removeUpdatesForExtension(id);
    for (const fn of entry.disposers) {
      try {
        fn();
      } catch (err) {
        console.error(`[ExtensionManager] dispose callback error for "${id}":`, err);
      }
    }
    entry.disposers = [];
    try {
      entry.compiled?.dispose?.();
    } catch (err) {
      console.error(`[ExtensionManager] session dispose error for "${id}":`, err);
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
  savedAt: number,
): ExtensionVersionSnapshot[] {
  const filtered = existing.filter((v) => v.version !== manifest.version);
  filtered.unshift({
    version: manifest.version,
    manifest: structuredClone(manifest),
    files: structuredClone(files),
    savedAt,
  });
  return filtered.slice(0, 12);
}

function mergeVersions(
  prev: ExtensionVersionSnapshot[],
  incoming: ExtensionVersionSnapshot[],
  manifest: ExtensionManifest,
  files: Record<string, ExtensionFile>,
): ExtensionVersionSnapshot[] {
  const map = new Map<string, ExtensionVersionSnapshot>();
  for (const v of prev) map.set(v.version, structuredClone(v));
  for (const v of incoming) map.set(v.version, structuredClone(v));
  if (!map.has(manifest.version)) {
    map.set(manifest.version, {
      version: manifest.version,
      manifest: structuredClone(manifest),
      files: structuredClone(files),
      savedAt: Date.now(),
    });
  }
  return Array.from(map.values()).sort((a, b) => b.savedAt - a.savedAt);
}
