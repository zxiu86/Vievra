import { TypedEventEmitter } from '../core/events/TypedEventEmitter';
import type { ResourceManager } from '../core/resources/ResourceManager';
import type { Vec3, WorldEntity } from '../core/types';
import type { WorldRuntime } from '../core/world/WorldRuntime';
import {
  NOVERA_EXTENSION_API_VERSION,
  type AssetDefinition,
  type CustomExtensionPackage,
  type ExtensionManifest,
  type ExtensionToolDefinition,
  type NoveraExtension,
  type NoveraExtensionContext,
} from './ExtensionAPI';
import { buildGroupFromPartSpecs } from './ProceduralMeshBuilder';

export type ExtensionStatus = 'installed' | 'active' | 'disabled' | 'error';

export interface ExtensionRecord {
  manifest: ExtensionManifest;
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
    errors.push('Invalid extension id (must be alphanumeric with dots/dashes).');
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

interface InternalEntry {
  extension: NoveraExtension;
  status: ExtensionStatus;
  errorMessage?: string;
  builtIn: boolean;
  cleanups: Array<() => void>;
}

/**
 * Core ExtensionRegistry.
 * Handles discovery, validation, dependency checks, error-isolated activation,
 * staged updates with rollback, disabling, and clean resource disposal.
 *
 * Guarantee: Disabling or uninstalling an extension NEVER deletes placed
 * project entities from WorldRuntime.
 */
export class ExtensionRegistry {
  readonly events = new TypedEventEmitter<ExtensionRegistryEvents>();

  private entries = new Map<string, InternalEntry>();
  private assets = new Map<string, AssetDefinition>();
  private tools = new Map<string, ExtensionToolDefinition>();
  private world: WorldRuntime;
  private resources: ResourceManager;
  private onSpawnRequest?: (
    asset: AssetDefinition,
    position: Vec3,
    properties?: Record<string, unknown>,
  ) => WorldEntity | null;

  constructor(
    world: WorldRuntime,
    resources: ResourceManager,
    onSpawnRequest?: (
      asset: AssetDefinition,
      position: Vec3,
      properties?: Record<string, unknown>,
    ) => WorldEntity | null,
  ) {
    this.world = world;
    this.resources = resources;
    this.onSpawnRequest = onSpawnRequest;
  }

  install(extension: NoveraExtension, options?: { builtIn?: boolean }): void {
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
      status: 'installed',
      builtIn: Boolean(options?.builtIn),
      cleanups: [],
    });
    this.emitAll();
  }

  /**
   * Installs a declarative JSON CustomExtensionPackage into the studio at runtime.
   */
  installCustomPackage(pkg: CustomExtensionPackage): NoveraExtension {
    const validation = validateExtensionManifest(pkg.manifest);
    if (!validation.valid) {
      throw new Error(`Invalid package manifest: ${validation.errors.join('; ')}`);
    }
    if (!Array.isArray(pkg.assets) || pkg.assets.length === 0) {
      throw new Error('Custom extension package must include at least one asset.');
    }

    const ext: NoveraExtension = {
      manifest: pkg.manifest,
      activate: (ctx) => {
        for (const assetSpec of pkg.assets) {
          ctx.registerAsset({
            id: assetSpec.id,
            name: assetSpec.name,
            category: assetSpec.category,
            description: assetSpec.description,
            iconColor: assetSpec.iconColor ?? '#60a5fa',
            footprint: assetSpec.footprint,
            pivot: assetSpec.pivot ?? 'bottom-center',
            defaultProperties: {},
            surfaceCapabilities: assetSpec.surfaceCapabilities,
            defaultLocalLights: assetSpec.localLights,
            buildMesh: (buildCtx) =>
              buildGroupFromPartSpecs(
                assetSpec.parts,
                buildCtx.acquireGeometry,
                buildCtx.acquireMaterial,
                buildCtx.entity.materialOverride,
                `${pkg.manifest.id}:${assetSpec.id}`,
              ),
            createSnapshot: () => ({
              footprint: assetSpec.footprint,
              pivot: assetSpec.pivot ?? 'bottom-center',
              parts: structuredClone(assetSpec.parts),
            }),
          });
        }
      },
    };

    this.install(ext, { builtIn: false });
    return ext;
  }

  async activate(id: string): Promise<boolean> {
    const entry = this.entries.get(id);
    if (!entry) return false;
    if (entry.status === 'active') return true;

    // Verify dependencies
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
      // Error isolation: rollback partial registrations from this failed activation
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
   * Safe staged update with rollback on validation or activation failure.
   */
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

    if (wasActive) {
      await this.disable(id);
    }

    previous.extension = nextExtension;
    if (wasActive) {
      const ok = await this.activate(id);
      if (!ok) {
        // Rollback to prior working version
        const err = previous.errorMessage ?? 'Activation failed during update';
        previous.extension = prevExt;
        await this.activate(id);
        return { ok: false, error: `Update rolled back: ${err}` };
      }
    }
    this.emitAll();
    return { ok: true };
  }

  private createContext(id: string, entry: InternalEntry): NoveraExtensionContext {
    return {
      extensionId: id,
      apiVersion: NOVERA_EXTENSION_API_VERSION,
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
      getWorldEntities: () => this.world.getAllEntities(),
      updateEnvironment: (patch) => {
        this.world.setEnvironment(patch);
      },
      getEnvironment: () => this.world.getEnvironment(),
      spawnEntityFromAsset: (assetId, position, properties) => {
        const asset = this.assets.get(assetId);
        if (!asset || !this.onSpawnRequest) return null;
        return this.onSpawnRequest(asset, position, properties);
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
      if (asset.extensionId === id) {
        this.assets.delete(assetId);
      }
    }
    for (const [toolId, tool] of Array.from(this.tools.entries())) {
      if (tool.extensionId === id) {
        this.tools.delete(toolId);
      }
    }

    // Dispose extension-owned GPU resources cleanly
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
        status: entry.status,
        errorMessage: entry.errorMessage,
        assetCount,
        toolCount,
        builtIn: entry.builtIn,
      });
    }
    return records;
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
