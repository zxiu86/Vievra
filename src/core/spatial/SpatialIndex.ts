import type { Vec3, WorldBounds } from '../types';

export interface SpatialEntry {
  id: string;
  position: Vec3;
  radius: number;
  chunkKey: string;
}

export interface SpatialChunk {
  key: string;
  cx: number;
  cz: number;
  entityIds: Set<string>;
}

/**
 * Expandable spatial chunk index.
 *
 * - Never pre-allocates fixed terrain or empty chunks.
 * - Allocates chunks strictly on demand as entities are registered.
 * - Prunes empty chunks automatically when entities are removed.
 * - Computes dynamic world bounds and floating-origin shift threshold for
 *   numerical stability at very large coordinates.
 */
export class SpatialIndex {
  readonly chunkSize: number;
  readonly floatingOriginThreshold: number;

  private chunks = new Map<string, SpatialChunk>();
  private entries = new Map<string, SpatialEntry>();
  private worldOriginOffset: Vec3 = { x: 0, y: 0, z: 0 };

  constructor(chunkSize = 64, floatingOriginThreshold = 10_000) {
    if (chunkSize <= 0) {
      throw new Error('SpatialIndex chunkSize must be positive');
    }
    this.chunkSize = chunkSize;
    this.floatingOriginThreshold = floatingOriginThreshold;
  }

  static makeChunkKey(cx: number, cz: number): string {
    return `${cx},${cz}`;
  }

  getChunkCoords(x: number, z: number): { cx: number; cz: number; key: string } {
    const cx = Math.floor(x / this.chunkSize);
    const cz = Math.floor(z / this.chunkSize);
    return { cx, cz, key: SpatialIndex.makeChunkKey(cx, cz) };
  }

  register(id: string, position: Vec3, radius = 1): SpatialEntry {
    // Remove previous registration if entity moved
    if (this.entries.has(id)) {
      this.unregister(id);
    }

    const { cx, cz, key } = this.getChunkCoords(position.x, position.z);
    let chunk = this.chunks.get(key);
    if (!chunk) {
      chunk = { key, cx, cz, entityIds: new Set() };
      this.chunks.set(key, chunk);
    }
    chunk.entityIds.add(id);

    const entry: SpatialEntry = {
      id,
      position: { ...position },
      radius: Math.max(0.1, radius),
      chunkKey: key,
    };
    this.entries.set(id, entry);
    return entry;
  }

  updatePosition(id: string, position: Vec3, radius?: number): SpatialEntry {
    const existing = this.entries.get(id);
    return this.register(id, position, radius ?? existing?.radius ?? 1);
  }

  unregister(id: string): boolean {
    const existing = this.entries.get(id);
    if (!existing) return false;

    const chunk = this.chunks.get(existing.chunkKey);
    if (chunk) {
      chunk.entityIds.delete(id);
      if (chunk.entityIds.size === 0) {
        // Reclaim empty chunks immediately
        this.chunks.delete(existing.chunkKey);
      }
    }
    this.entries.delete(id);
    return true;
  }

  clear(): void {
    this.chunks.clear();
    this.entries.clear();
    this.worldOriginOffset = { x: 0, y: 0, z: 0 };
  }

  getAllocatedChunkCount(): number {
    return this.chunks.size;
  }

  getAllocatedChunks(): SpatialChunk[] {
    return Array.from(this.chunks.values());
  }

  getEntry(id: string): SpatialEntry | undefined {
    return this.entries.get(id);
  }

  /**
   * Query entity IDs within `radius` of `(x, z)` in O(local chunks) rather than O(total world).
   */
  queryRadius(x: number, z: number, radius: number): string[] {
    const minCx = Math.floor((x - radius) / this.chunkSize);
    const maxCx = Math.floor((x + radius) / this.chunkSize);
    const minCz = Math.floor((z - radius) / this.chunkSize);
    const maxCz = Math.floor((z + radius) / this.chunkSize);

    const result: string[] = [];
    const rSq = radius * radius;

    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cz = minCz; cz <= maxCz; cz++) {
        const chunk = this.chunks.get(SpatialIndex.makeChunkKey(cx, cz));
        if (!chunk) continue;
        for (const id of chunk.entityIds) {
          const entry = this.entries.get(id);
          if (!entry) continue;
          const dx = entry.position.x - x;
          const dz = entry.position.z - z;
          const effectiveR = radius + entry.radius;
          if (dx * dx + dz * dz <= Math.max(rSq, effectiveR * effectiveR)) {
            result.push(id);
          }
        }
      }
    }
    return result;
  }

  /**
   * Computes dynamic world bounds from registered entries.
   * Returns zeroed bounds when the world is empty.
   */
  getWorldBounds(): WorldBounds {
    if (this.entries.size === 0) {
      return {
        minX: 0,
        maxX: 0,
        minY: 0,
        maxY: 0,
        minZ: 0,
        maxZ: 0,
        allocatedChunks: 0,
        entityCount: 0,
      };
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;

    for (const e of this.entries.values()) {
      if (e.position.x - e.radius < minX) minX = e.position.x - e.radius;
      if (e.position.x + e.radius > maxX) maxX = e.position.x + e.radius;
      if (e.position.y - e.radius < minY) minY = e.position.y - e.radius;
      if (e.position.y + e.radius > maxY) maxY = e.position.y + e.radius;
      if (e.position.z - e.radius < minZ) minZ = e.position.z - e.radius;
      if (e.position.z + e.radius > maxZ) maxZ = e.position.z + e.radius;
    }

    return {
      minX,
      maxX,
      minY,
      maxY,
      minZ,
      maxZ,
      allocatedChunks: this.chunks.size,
      entityCount: this.entries.size,
    };
  }

  /**
   * Floating-origin support: recommends shifting local render space when camera
   * moves beyond `floatingOriginThreshold` from current origin offset.
   */
  evaluateFloatingOrigin(cameraPosition: Vec3): { shifted: boolean; offset: Vec3 } {
    const dx = cameraPosition.x - this.worldOriginOffset.x;
    const dz = cameraPosition.z - this.worldOriginOffset.z;
    const dist = Math.hypot(dx, dz);
    if (dist > this.floatingOriginThreshold) {
      this.worldOriginOffset = {
        x: Math.round(cameraPosition.x / this.chunkSize) * this.chunkSize,
        y: 0,
        z: Math.round(cameraPosition.z / this.chunkSize) * this.chunkSize,
      };
      return { shifted: true, offset: { ...this.worldOriginOffset } };
    }
    return { shifted: false, offset: { ...this.worldOriginOffset } };
  }

  getWorldOriginOffset(): Vec3 {
    return { ...this.worldOriginOffset };
  }
}
