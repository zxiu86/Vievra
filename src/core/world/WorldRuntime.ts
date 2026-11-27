import { TypedEventEmitter } from '../events/TypedEventEmitter';
import { SpatialIndex } from '../spatial/SpatialIndex';
import {
  DEFAULT_EMPTY_ENVIRONMENT,
  type DirectorCamera,
  type EnvironmentConfig,
  type RegisteredSurface,
  type SurfaceCapability,
  type TimelineState,
  type Transform,
  type Vec3,
  type WorldBounds,
  type WorldEntity,
} from '../types';

export interface WorldEvents extends Record<string, unknown> {
  'entity:added': WorldEntity;
  'entity:updated': WorldEntity;
  'entity:removed': { id: string };
  'surface:registered': RegisteredSurface;
  'surface:unregistered': { id: string };
  'environment:changed': EnvironmentConfig;
  'world:cleared': undefined;
  'cameras:changed': DirectorCamera[];
  'timeline:changed': TimelineState;
}

/**
 * Core WorldRuntime.
 *
 * Architectural guarantee:
 * - Starts COMPLETELY EMPTY (no terrain, no ground mesh, no city, no trees).
 * - Owns placed project entities independently from extensions.
 * - Tracks expandable spatial chunks and registered surfaces dynamically.
 */
export class WorldRuntime {
  readonly events = new TypedEventEmitter<WorldEvents>();
  readonly spatial: SpatialIndex;

  private entities = new Map<string, WorldEntity>();
  private surfaces = new Map<string, RegisteredSurface>();
  private environment: EnvironmentConfig = { ...DEFAULT_EMPTY_ENVIRONMENT };
  private directorCameras: DirectorCamera[] = [];
  private activeDirectorCameraId: string | null = null;
  private timeline: TimelineState = {
    duration: 10,
    fps: 30,
    tracks: [],
  };

  constructor(chunkSize = 64) {
    this.spatial = new SpatialIndex(chunkSize);
  }

  // --- Entity Lifecycle ---

  addEntity(entity: WorldEntity): WorldEntity {
    const copy: WorldEntity = structuredClone(entity);
    this.entities.set(copy.id, copy);
    const radius = Math.max(
      copy.footprint.x * copy.transform.scale.x,
      copy.footprint.z * copy.transform.scale.z,
      1,
    ) * 0.5;
    this.spatial.register(copy.id, copy.transform.position, radius);
    this.events.emit('entity:added', copy);
    return copy;
  }

  getEntity(id: string): WorldEntity | undefined {
    return this.entities.get(id);
  }

  getAllEntities(): WorldEntity[] {
    return Array.from(this.entities.values());
  }

  getEntityCount(): number {
    return this.entities.size;
  }

  updateEntityTransform(id: string, transform: Transform): WorldEntity | null {
    const existing = this.entities.get(id);
    if (!existing) return null;
    existing.transform = structuredClone(transform);
    existing.updatedAt = Date.now();
    const radius = Math.max(
      existing.footprint.x * existing.transform.scale.x,
      existing.footprint.z * existing.transform.scale.z,
      1,
    ) * 0.5;
    this.spatial.updatePosition(id, existing.transform.position, radius);

    // Sync any registered surface bounds attached to this entity
    for (const surface of this.surfaces.values()) {
      if (surface.entityId === id) {
        const halfX = (existing.footprint.x * existing.transform.scale.x) / 2;
        const halfZ = (existing.footprint.z * existing.transform.scale.z) / 2;
        const height = existing.footprint.y * existing.transform.scale.y;
        surface.bounds = {
          minX: existing.transform.position.x - halfX,
          maxX: existing.transform.position.x + halfX,
          minY: existing.transform.position.y,
          maxY: existing.transform.position.y + height,
          minZ: existing.transform.position.z - halfZ,
          maxZ: existing.transform.position.z + halfZ,
        };
      }
    }

    this.events.emit('entity:updated', existing);
    return existing;
  }

  updateEntity(id: string, patch: Partial<WorldEntity>): WorldEntity | null {
    const existing = this.entities.get(id);
    if (!existing) return null;
    const updated: WorldEntity = {
      ...existing,
      ...patch,
      id: existing.id,
      updatedAt: Date.now(),
    };
    this.entities.set(id, updated);
    if (patch.transform) {
      const radius = Math.max(
        updated.footprint.x * updated.transform.scale.x,
        updated.footprint.z * updated.transform.scale.z,
        1,
      ) * 0.5;
      this.spatial.updatePosition(id, updated.transform.position, radius);
    }
    this.events.emit('entity:updated', updated);
    return updated;
  }

  removeEntity(id: string): boolean {
    const existed = this.entities.delete(id);
    if (!existed) return false;
    this.spatial.unregister(id);

    // Unregister any surfaces owned by this entity
    for (const [surfaceId, surface] of Array.from(this.surfaces.entries())) {
      if (surface.entityId === id) {
        this.surfaces.delete(surfaceId);
        this.events.emit('surface:unregistered', { id: surfaceId });
      }
    }

    this.events.emit('entity:removed', { id });
    return true;
  }

  clearWorld(): void {
    this.entities.clear();
    this.surfaces.clear();
    this.spatial.clear();
    this.directorCameras = [];
    this.activeDirectorCameraId = null;
    this.timeline = { duration: 10, fps: 30, tracks: [] };
    this.environment = { ...DEFAULT_EMPTY_ENVIRONMENT };
    this.events.emit('world:cleared', undefined);
    this.events.emit('environment:changed', this.environment);
    this.events.emit('cameras:changed', []);
    this.events.emit('timeline:changed', this.timeline);
  }

  // --- Surface Registration ---

  registerSurface(surface: RegisteredSurface): RegisteredSurface {
    this.surfaces.set(surface.id, surface);
    this.events.emit('surface:registered', surface);
    return surface;
  }

  unregisterSurface(surfaceId: string): boolean {
    const removed = this.surfaces.delete(surfaceId);
    if (removed) {
      this.events.emit('surface:unregistered', { id: surfaceId });
    }
    return removed;
  }

  getSurfaces(requiredCapability?: SurfaceCapability): RegisteredSurface[] {
    const all = Array.from(this.surfaces.values());
    if (!requiredCapability) return all;
    return all.filter((s) => s.capabilities.includes(requiredCapability));
  }

  /**
   * Queries registered surfaces for elevation at `(worldX, worldZ)` without assuming
   * any global flat ground plane exists. Returns `null` if no surface covers this point.
   */
  sampleSurfaceAt(
    worldX: number,
    worldZ: number,
    requiredCapability: SurfaceCapability = 'placeable',
  ): { y: number; normal: Vec3; surface: RegisteredSurface } | null {
    let best: { y: number; normal: Vec3; surface: RegisteredSurface } | null = null;
    for (const surface of this.surfaces.values()) {
      if (!surface.capabilities.includes(requiredCapability)) continue;
      const b = surface.bounds;
      if (worldX < b.minX || worldX > b.maxX || worldZ < b.minZ || worldZ > b.maxZ) {
        continue;
      }
      const sampledY = surface.getHeightAt ? surface.getHeightAt(worldX, worldZ) : b.maxY;
      if (sampledY === null) continue;
      if (!best || sampledY > best.y) {
        const normal = surface.getNormalAt
          ? surface.getNormalAt(worldX, worldZ)
          : { x: 0, y: 1, z: 0 };
        best = { y: sampledY, normal, surface };
      }
    }
    return best;
  }

  // --- Environment ---

  getEnvironment(): EnvironmentConfig {
    return { ...this.environment };
  }

  setEnvironment(patch: Partial<EnvironmentConfig>): EnvironmentConfig {
    this.environment = { ...this.environment, ...patch };
    this.events.emit('environment:changed', this.getEnvironment());
    return this.getEnvironment();
  }

  // --- Director Cameras ---

  getDirectorCameras(): DirectorCamera[] {
    return this.directorCameras.map((c) => structuredClone(c));
  }

  setDirectorCameras(cameras: DirectorCamera[], activeId: string | null = this.activeDirectorCameraId): void {
    this.directorCameras = cameras.map((c) => structuredClone(c));
    this.activeDirectorCameraId = activeId;
    this.events.emit('cameras:changed', this.getDirectorCameras());
  }

  addDirectorCamera(camera: DirectorCamera): DirectorCamera {
    const copy = structuredClone(camera);
    this.directorCameras.push(copy);
    this.events.emit('cameras:changed', this.getDirectorCameras());
    return copy;
  }

  updateDirectorCamera(id: string, patch: Partial<DirectorCamera>): void {
    const idx = this.directorCameras.findIndex((c) => c.id === id);
    if (idx === -1) return;
    this.directorCameras[idx] = { ...this.directorCameras[idx], ...patch, id };
    this.events.emit('cameras:changed', this.getDirectorCameras());
  }

  removeDirectorCamera(id: string): void {
    this.directorCameras = this.directorCameras.filter((c) => c.id !== id);
    if (this.activeDirectorCameraId === id) {
      this.activeDirectorCameraId = null;
    }
    this.events.emit('cameras:changed', this.getDirectorCameras());
  }

  getActiveDirectorCameraId(): string | null {
    return this.activeDirectorCameraId;
  }

  setActiveDirectorCameraId(id: string | null): void {
    this.activeDirectorCameraId = id;
    this.events.emit('cameras:changed', this.getDirectorCameras());
  }

  // --- Timeline ---

  getTimeline(): TimelineState {
    return structuredClone(this.timeline);
  }

  setTimeline(timeline: TimelineState): void {
    this.timeline = structuredClone(timeline);
    this.events.emit('timeline:changed', this.getTimeline());
  }

  getWorldBounds(): WorldBounds {
    return this.spatial.getWorldBounds();
  }
}
