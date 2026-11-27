import * as THREE from 'three';
import { TypedEventEmitter } from '../core/events/TypedEventEmitter';
import type { ResourceManager } from '../core/resources/ResourceManager';
import type { PivotMode, SurfaceCapability, Vec3, WorldEntity } from '../core/types';
import type { WorldRuntime } from '../core/world/WorldRuntime';
import {
  NOVERA_EXTENSION_API_VERSION,
  type AssetDefinition,
  type ExtensionManifest,
  type ExtensionToolDefinition,
  type NoveraExtension,
  type NoveraExtensionContext,
  type WorldAddOptions,
} from './ExtensionAPI';
import { compileExtensionFromSource } from './ExtensionCodeRunner';
import { captureSnapshotFromObject3D } from './ProceduralMeshBuilder';

export type ExtensionStatus = 'installed' | 'active' | 'disabled' | 'error';

export interface ExtensionRecord {
  manifest: ExtensionManifest;
  code: string;
  status: ExtensionStatus;
  errorMessage?: string;
  assetCount: number;
  toolCount: number;
  builtIn: boolean;
}

export interface ExtensionRegistryEvents extends Record<string, unknown> {
  'extensions:changed': ExtensionRecord[];
  'assets:changed': AssetDefinition[];
  'tools:changed': ExtensionToolDefinition[];
  'live-objects:changed': undefined;
}

export interface ManifestValidation {
  valid: boolean;
  errors: string[];
}

function parseSemverMajor(version: string): number | null {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  return match ? Number(match[1]) : null;
}

export function validateExtensionManifest(manifest: unknown): ManifestValidation {
  const errors: string[] = [];
  if (!manifest || typeof manifest !== 'object') {
    return { valid: false, errors: ['Manifest must be an object.'] };
  }
  const m = manifest as Partial<ExtensionManifest>;
  if (!m.id || typeof m.id !== 'string' || !/^[a-z0-9][a-z0-9._-]+$/i.test(m.id)) {
    errors.push('Invalid extension id (use letters, numbers, dots, or dashes).');
  }
  if (!m.name || typeof m.name !== 'string') errors.push('Missing extension name.');
  if (!m.version || typeof m.version !== 'string') errors.push('Missing extension version.');
  if (!m.apiVersion || typeof m.apiVersion !== 'string') {
    errors.push('Missing apiVersion.');
  } else {
    const reqMajor = parseSemverMajor(m.apiVersion);
    const coreMajor = parseSemverMajor(NOVERA_EXTENSION_API_VERSION);
    if (reqMajor === null || reqMajor !== coreMajor) {
      errors.push(
        `Incompatible apiVersion "${m.apiVersion}" (Core supports ${NOVERA_EXTENSION_API_VERSION}).`,
      );
    }
  }
  if (!Array.isArray(m.capabilities)) {
    errors.push('Manifest capabilities must be an array.');
  }
  return { valid: errors.length === 0, errors };
}

function toVec3(v?: Vec3 | [number, number, number], fallback: Vec3 = { x: 0, y: 0, z: 0 }): Vec3 {
  if (!v) return { ...fallback };
  if (Array.isArray(v)) {
    return { x: Number(v[0]) || 0, y: Number(v[1]) || 0, z: Number(v[2]) || 0 };
  }
  return { x: Number(v.x) || 0, y: Number(v.y) || 0, z: Number(v.z) || 0 };
}

interface InternalEntry {
  extension: NoveraExtension;
  code: string;
  status: ExtensionStatus;
  errorMessage?: string;
  builtIn: boolean;
  cleanups: Array<() => void>;
}

/**
 * Core ExtensionRegistry.
 * Handles manifest validation, compilation of user JS extensions, dependency checks,
 * error isolation, live reload with rollback, disabling, and clean resource disposal.
 *
 * Guarantee: Disabling or uninstalling an extension NEVER deletes placed
 * project entities from WorldRuntime.
 */
export class ExtensionRegistry {
  readonly events = new TypedEventEmitter<ExtensionRegistryEvents>();

  private entries = new Map<string, InternalEntry>();
  private assets = new Map<string, AssetDefinition>();
  private tools = new Map<string, ExtensionToolDefinition>();
  /** Live Three.js Object3Ds added programmatically by active extensions */
  private liveObjects = new Map<string, THREE.Object3D>();
  private world: WorldRuntime;
  private resources: ResourceManager;

  constructor(world: WorldRuntime, resources: ResourceManager) {
    this.world = world;
    this.resources = resources;
  }

  install(extension: NoveraExtension, options?: { builtIn?: boolean; code?: string }): void {
    const validation = validateExtensionManifest(extension.manifest);
    if (!validation.valid) {
      throw new Error(
        `Extension "${extension.manifest?.id ?? 'unknown'}" failed validation: ${validation.errors.join('; ')}`,
      );
    }
    const id = extension.manifest.id;
    if (this.entries.has(id)) {
      throw new Error(`Extension "${id}" is already installed.`);
    }
    this.entries.set(id, {
      extension,
      code: options?.code ?? extension.code ?? '',
      status: 'installed',
      builtIn: Boolean(options?.builtIn),
      cleanups: [],
    });
    this.emitAll();
  }

  installFromSource(
    manifest: ExtensionManifest,
    code: string,
    options?: { builtIn?: boolean },
  ): NoveraExtension {
    const validation = validateExtensionManifest(manifest);
    if (!validation.valid) {
      throw new Error(`Manifest invalid: ${validation.errors.join('; ')}`);
    }
    const compiled = compileExtensionFromSource(manifest, code);
    if (!compiled.ok) {
      // Still register in error state so user can see error & edit code!
      const id = manifest.id;
      const fallbackExt: NoveraExtension = {
        manifest,
        code,
        activate: () => {
          throw new Error(compiled.error);
        },
      };
      this.entries.set(id, {
        extension: fallbackExt,
        code,
        status: 'error',
        errorMessage: compiled.error,
        builtIn: Boolean(options?.builtIn),
        cleanups: [],
      });
      this.emitAll();
      throw new Error(compiled.error);
    }

    this.install(compiled.extension, { builtIn: options?.builtIn, code });
    return compiled.extension;
  }

  async activate(id: string): Promise<boolean> {
    const entry = this.entries.get(id);
    if (!entry) return false;
    if (entry.status === 'active') return true;

    const deps = entry.extension.manifest.dependencies ?? [];
    for (const depId of deps) {
      const dep = this.entries.get(depId);
      if (!dep || dep.status !== 'active') {
        entry.status = 'error';
        entry.errorMessage = `Missing active dependency "${depId}".`;
        this.emitAll();
        return false;
      }
    }

    const ctx = this.createContext(id, entry);
    try {
      await entry.extension.activate(ctx);
      entry.status = 'active';
      entry.errorMessage = undefined;
      this.emitAll();
      return true;
    } catch (err) {
      this.cleanupExtensionRegistrations(id, entry);
      entry.status = 'error';
      entry.errorMessage = err instanceof Error ? err.message : String(err);
      console.error(`[ExtensionRegistry] Failed to activate "${id}":`, err);
      this.emitAll();
      return false;
    }
  }

  async disable(id: string): Promise<boolean> {
    const entry = this.entries.get(id);
    if (!entry) return false;
    if (entry.status === 'disabled') return true;

    try {
      await entry.extension.deactivate?.();
    } catch (err) {
      console.error(`[ExtensionRegistry] Error in deactivate for "${id}":`, err);
    }

    this.cleanupExtensionRegistrations(id, entry);
    entry.status = 'disabled';
    entry.errorMessage = undefined;
    this.emitAll();
    return true;
  }

  async reload(id: string): Promise<{ ok: boolean; error?: string }> {
    const entry = this.entries.get(id);
    if (!entry) return { ok: false, error: `Extension "${id}" not found.` };
    if (entry.code.trim()) {
      return this.updateSource(id, entry.extension.manifest, entry.code, true);
    }
    await this.disable(id);
    const ok = await this.activate(id);
    return ok ? { ok: true } : { ok: false, error: entry.errorMessage };
  }

  async uninstall(id: string): Promise<boolean> {
    const entry = this.entries.get(id);
    if (!entry) return false;
    if (entry.status === 'active') {
      await this.disable(id);
    } else {
      this.cleanupExtensionRegistrations(id, entry);
    }
    this.entries.delete(id);
    this.emitAll();
    return true;
  }

  /**
   * Updates an extension's manifest & source code, re-compiles it, and activates it.
   * Rolls back to the previous working version if compilation or activation fails.
   */
  async updateSource(
    id: string,
    nextManifest: ExtensionManifest,
    nextCode: string,
    activateNow = true,
  ): Promise<{ ok: boolean; error?: string }> {
    const entry = this.entries.get(id);
    if (!entry) return { ok: false, error: `Extension "${id}" is not installed.` };

    const validation = validateExtensionManifest(nextManifest);
    if (!validation.valid) {
      entry.status = 'error';
      entry.errorMessage = validation.errors.join('; ');
      this.emitAll();
      return { ok: false, error: entry.errorMessage };
    }

    const compiled = compileExtensionFromSource(nextManifest, nextCode);
    if (!compiled.ok) {
      entry.code = nextCode;
      entry.extension = { ...entry.extension, manifest: nextManifest, code: nextCode };
      entry.status = 'error';
      entry.errorMessage = compiled.error;
      this.emitAll();
      return { ok: false, error: compiled.error };
    }

    const prevExt = entry.extension;
    const prevCode = entry.code;
    const wasActive = entry.status === 'active';

    if (wasActive) {
      await this.disable(id);
    }

    entry.extension = compiled.extension;
    entry.code = nextCode;

    if (activateNow || wasActive) {
      const ok = await this.activate(id);
      if (!ok) {
        const err = entry.errorMessage ?? 'Activation failed.';
        // Keep updated code saved so user can fix it, OR restore if requested:
        // If previous version was active, restore live registrations cleanly while showing error!
        if (wasActive) {
          entry.extension = prevExt;
          entry.code = prevCode;
          await this.activate(id);
          // Re-apply edited code & error so user sees why reload failed
          entry.code = nextCode;
          entry.errorMessage = `Reload failed (kept previous running): ${err}`;
          this.emitAll();
        }
        return { ok: false, error: err };
      }
    } else {
      entry.status = 'disabled';
      entry.errorMessage = undefined;
      this.emitAll();
    }

    return { ok: true };
  }

  async updateExtension(nextExtension: NoveraExtension): Promise<{ ok: boolean; error?: string }> {
    const id = nextExtension.manifest?.id;
    if (!id || !this.entries.has(id)) {
      return { ok: false, error: `Extension "${id}" is not installed.` };
    }
    const validation = validateExtensionManifest(nextExtension.manifest);
    if (!validation.valid) {
      return { ok: false, error: validation.errors.join('; ') };
    }

    const previous = this.entries.get(id)!;
    const wasActive = previous.status === 'active';
    const prevExt = previous.extension;

    if (wasActive) await this.disable(id);
    previous.extension = nextExtension;
    if (wasActive) {
      const ok = await this.activate(id);
      if (!ok) {
        const err = previous.errorMessage ?? 'Activation failed during update';
        previous.extension = prevExt;
        await this.activate(id);
        return { ok: false, error: `Update rolled back: ${err}` };
      }
    }
    this.emitAll();
    return { ok: true };
  }

  getLiveObject(entityId: string): THREE.Object3D | undefined {
    return this.liveObjects.get(entityId);
  }

  private createContext(id: string, entry: InternalEntry): NoveraExtensionContext {
    return {
      extensionId: id,
      apiVersion: NOVERA_EXTENSION_API_VERSION,
      THREE,
      world: {
        add: (object: THREE.Object3D, options: WorldAddOptions = {}) => {
          const pos = toVec3(options.position, {
            x: object.position.x,
            y: object.position.y,
            z: object.position.z,
          });
          const rot = toVec3(options.rotation, {
            x: object.rotation.x,
            y: object.rotation.y,
            z: object.rotation.z,
          });
          const scl = toVec3(options.scale, {
            x: object.scale.x || 1,
            y: object.scale.y || 1,
            z: object.scale.z || 1,
          });

          // Normalize local group transform so entity transform controls world placement
          const visual = new THREE.Group();
          object.position.set(0, 0, 0);
          object.rotation.set(0, 0, 0);
          object.scale.set(1, 1, 1);
          visual.add(object);

          const pivot: PivotMode = options.pivot ?? 'bottom-center';
          const snapshot = captureSnapshotFromObject3D(visual, pivot);
          const surfaceCaps: SurfaceCapability[] | undefined =
            options.surface === true
              ? ['placeable', 'terrain', 'walkable']
              : Array.isArray(options.surface)
                ? options.surface
                : undefined;

          const sourceKey = options.id ? `${id}:${options.id}` : undefined;
          const now = Date.now();
          const newEntity: WorldEntity = {
            id: `ent_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
            name: options.name ?? (object.name || 'Extension Object'),
            assetId: sourceKey ?? `${id}:procedural`,
            extensionId: id,
            extensionVersion: entry.extension.manifest.version,
            sourceKey,
            category: options.category ?? 'Extension',
            transform: { position: pos, rotation: rot, scale: scl },
            pivot,
            footprint: snapshot.footprint,
            surfaceCapabilities: surfaceCaps,
            properties: {},
            snapshot,
            visible: true,
            locked: false,
            createdAt: now,
            updatedAt: now,
          };

          const saved = sourceKey
            ? this.world.upsertEntityBySourceKey(sourceKey, newEntity)
            : this.world.addEntity(newEntity);

          // Store live Three.js object so StudioEngine renders exact custom meshes/shaders
          this.liveObjects.set(saved.id, visual);

          if (surfaceCaps && surfaceCaps.length > 0) {
            const hx = (saved.footprint.x * scl.x) / 2;
            const hz = (saved.footprint.z * scl.z) / 2;
            const hy = saved.footprint.y * scl.y;
            this.world.registerSurface({
              id: `surf_${saved.id}`,
              entityId: saved.id,
              extensionId: id,
              label: saved.name,
              capabilities: surfaceCaps,
              bounds: {
                minX: pos.x - hx,
                maxX: pos.x + hx,
                minY: pos.y,
                maxY: pos.y + hy,
                minZ: pos.z - hz,
                maxZ: pos.z + hz,
              },
              getHeightAt: options.getHeightAt,
            });
          }

          this.events.emit('live-objects:changed', undefined);
          return saved;
        },
        remove: (entityId: string) => {
          this.liveObjects.delete(entityId);
          return this.world.removeEntity(entityId);
        },
        getEntities: () => this.world.getAllEntities(),
        sampleSurface: (worldX: number, worldZ: number) => {
          const hit = this.world.sampleSurfaceAt(worldX, worldZ, 'placeable');
          return hit ? hit.y : null;
        },
      },
      environment: {
        set: (patch) => {
          this.world.setEnvironment(patch);
        },
        get: () => this.world.getEnvironment(),
        reset: () => {
          this.world.resetEnvironment();
        },
      },
      registerAsset: (assetInput) => {
        const fullId = assetInput.id.includes(':') ? assetInput.id : `${id}:${assetInput.id}`;
        const asset: AssetDefinition = {
          ...assetInput,
          id: fullId,
          extensionId: id,
        };
        this.assets.set(fullId, asset);
      },
      registerTool: (toolInput) => {
        const fullId = toolInput.id.includes(':') ? toolInput.id : `${id}:${toolInput.id}`;
        const tool: ExtensionToolDefinition = {
          ...toolInput,
          id: fullId,
          extensionId: id,
        };
        this.tools.set(fullId, tool);
      },
      onCleanup: (fn) => {
        entry.cleanups.push(fn);
      },
    };
  }

  private cleanupExtensionRegistrations(id: string, entry: InternalEntry): void {
    for (const fn of entry.cleanups) {
      try {
        fn();
      } catch (err) {
        console.error(`[ExtensionRegistry] Cleanup callback error for "${id}":`, err);
      }
    }
    entry.cleanups = [];

    for (const [assetId, asset] of Array.from(this.assets.entries())) {
      if (asset.extensionId === id) this.assets.delete(assetId);
    }
    for (const [toolId, tool] of Array.from(this.tools.entries())) {
      if (tool.extensionId === id) this.tools.delete(toolId);
    }

    // Remove runtime live-object references for this extension while preserving WorldEntity snapshots!
    for (const ent of this.world.getAllEntities()) {
      if (ent.extensionId === id) {
        this.liveObjects.delete(ent.id);
      }
    }

    this.resources.disposeByOwner(`ext:${id}`);
  }

  getExtensions(): ExtensionRecord[] {
    const records: ExtensionRecord[] = [];
    for (const [id, entry] of this.entries.entries()) {
      let assetCount = 0;
      for (const a of this.assets.values()) {
        if (a.extensionId === id) assetCount++;
      }
      let toolCount = 0;
      for (const t of this.tools.values()) {
        if (t.extensionId === id) toolCount++;
      }
      records.push({
        manifest: entry.extension.manifest,
        code: entry.code,
        status: entry.status,
        errorMessage: entry.errorMessage,
        assetCount,
        toolCount,
        builtIn: entry.builtIn,
      });
    }
    return records;
  }

  getExtension(id: string): ExtensionRecord | null {
    return this.getExtensions().find((r) => r.manifest.id === id) ?? null;
  }

  getExtensionStatus(id: string): ExtensionStatus | null {
    return this.entries.get(id)?.status ?? null;
  }

  getAsset(assetId: string): AssetDefinition | undefined {
    return this.assets.get(assetId);
  }

  getAllAssets(): AssetDefinition[] {
    return Array.from(this.assets.values());
  }

  getAllTools(): ExtensionToolDefinition[] {
    return Array.from(this.tools.values());
  }

  private emitAll(): void {
    this.events.emit('extensions:changed', this.getExtensions());
    this.events.emit('assets:changed', this.getAllAssets());
    this.events.emit('tools:changed', this.getAllTools());
  }
}
