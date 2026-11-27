import * as THREE from 'three';

export type ManagedResourceKind = 'geometry' | 'material' | 'texture';

interface ResourceRecord {
  key: string;
  kind: ManagedResourceKind;
  ownerId: string;
  resource: THREE.BufferGeometry | THREE.Material | THREE.Texture;
  refCount: number;
}

export interface ResourceStats {
  geometries: number;
  materials: number;
  textures: number;
  totalRefs: number;
  disposedCount: number;
}

/**
 * Centralized Core ResourceManager.
 * Tracks geometries, materials, and textures with reference counting and owner
 * tags so extension unloads and entity removals dispose GPU memory cleanly.
 */
export class ResourceManager {
  private records = new Map<string, ResourceRecord>();
  private disposedCount = 0;

  acquireGeometry(
    key: string,
    ownerId: string,
    factory: () => THREE.BufferGeometry,
  ): THREE.BufferGeometry {
    const existing = this.records.get(key);
    if (existing && existing.kind === 'geometry') {
      existing.refCount++;
      return existing.resource as THREE.BufferGeometry;
    }
    const geo = factory();
    this.records.set(key, {
      key,
      kind: 'geometry',
      ownerId,
      resource: geo,
      refCount: 1,
    });
    return geo;
  }

  acquireMaterial(
    key: string,
    ownerId: string,
    factory: () => THREE.Material,
  ): THREE.Material {
    const existing = this.records.get(key);
    if (existing && existing.kind === 'material') {
      existing.refCount++;
      return existing.resource as THREE.Material;
    }
    const mat = factory();
    this.records.set(key, {
      key,
      kind: 'material',
      ownerId,
      resource: mat,
      refCount: 1,
    });
    return mat;
  }

  acquireTexture(
    key: string,
    ownerId: string,
    factory: () => THREE.Texture,
  ): THREE.Texture {
    const existing = this.records.get(key);
    if (existing && existing.kind === 'texture') {
      existing.refCount++;
      return existing.resource as THREE.Texture;
    }
    const tex = factory();
    this.records.set(key, {
      key,
      kind: 'texture',
      ownerId,
      resource: tex,
      refCount: 1,
    });
    return tex;
  }

  release(key: string): boolean {
    const record = this.records.get(key);
    if (!record) return false;
    record.refCount--;
    if (record.refCount <= 0) {
      this.disposeRecord(record);
      this.records.delete(key);
      return true;
    }
    return false;
  }

  /**
   * Disposes all resources belonging to a specific owner (e.g., when an extension
   * is disabled/uninstalled or an ephemeral preview is torn down).
   */
  disposeByOwner(ownerId: string): number {
    let count = 0;
    for (const [key, record] of Array.from(this.records.entries())) {
      if (record.ownerId === ownerId) {
        this.disposeRecord(record);
        this.records.delete(key);
        count++;
      }
    }
    return count;
  }

  /**
   * Recursively disposes an unmanaged or cloned THREE.Object3D hierarchy that
   * isn't shared via cached keys.
   */
  disposeObject3D(root: THREE.Object3D): void {
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        const geoKey = obj.userData?.managedGeoKey as string | undefined;
        if (geoKey) {
          this.release(geoKey);
        } else {
          obj.geometry?.dispose();
        }

        const matKey = obj.userData?.managedMatKey as string | undefined;
        if (matKey) {
          this.release(matKey);
        } else if (Array.isArray(obj.material)) {
          obj.material.forEach((m) => m.dispose());
        } else if (obj.material) {
          obj.material.dispose();
        }
      }
    });
  }

  private disposeRecord(record: ResourceRecord): void {
    record.resource.dispose();
    this.disposedCount++;
  }

  getStats(): ResourceStats {
    let geometries = 0;
    let materials = 0;
    let textures = 0;
    let totalRefs = 0;

    for (const rec of this.records.values()) {
      totalRefs += rec.refCount;
      if (rec.kind === 'geometry') geometries++;
      else if (rec.kind === 'material') materials++;
      else textures++;
    }

    return {
      geometries,
      materials,
      textures,
      totalRefs,
      disposedCount: this.disposedCount,
    };
  }

  disposeAll(): void {
    for (const rec of this.records.values()) {
      this.disposeRecord(rec);
    }
    this.records.clear();
  }
}
