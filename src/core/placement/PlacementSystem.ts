import type { PivotMode, SurfaceCapability, Vec3, WorldEntity } from '../types';
import type { WorldRuntime } from '../world/WorldRuntime';

export interface PlacementQuery {
  worldX: number;
  worldZ: number;
  surfaceHitY?: number | null;
  footprint: Vec3;
  scale: Vec3;
  pivot: PivotMode;
  snapEnabled: boolean;
  snapStep: number;
  /** Optional explicit void Y=0 fallback ONLY when user activates void-plane placement aid */
  allowVoidPlane?: boolean;
  requiredSurfaceCapability?: SurfaceCapability;
  checkCollisions?: boolean;
  ignoreEntityId?: string;
}

export interface PlacementSolution {
  valid: boolean;
  reason?: string;
  position: Vec3;
  surfaceId: string | null;
  collidingEntityIds: string[];
}

export function snapCoordinate(value: number, step: number): number {
  if (step <= 0) return value;
  return Math.round(value / step) * step;
}

/**
 * Computes the Y offset required so an object with the given pivot and footprint
 * rests flush on `surfaceY` without sinking or floating.
 */
export function computePivotRestY(
  surfaceY: number,
  footprintY: number,
  scaleY: number,
  pivot: PivotMode,
): number {
  if (pivot === 'center') {
    return surfaceY + (footprintY * scaleY) / 2;
  }
  // 'bottom-center' and 'origin' already place local y=0 at base
  return surfaceY;
}

export function aabbOverlapXZ(
  posA: Vec3,
  sizeA: Vec3,
  scaleA: Vec3,
  posB: Vec3,
  sizeB: Vec3,
  scaleB: Vec3,
  margin = 0.05,
): boolean {
  const halfAx = (sizeA.x * scaleA.x) * 0.5 - margin;
  const halfAz = (sizeA.z * scaleA.z) * 0.5 - margin;
  const halfBx = (sizeB.x * scaleB.x) * 0.5 - margin;
  const halfBz = (sizeB.z * scaleB.z) * 0.5 - margin;

  if (halfAx <= 0 || halfAz <= 0 || halfBx <= 0 || halfBz <= 0) return false;

  const overlapX = Math.abs(posA.x - posB.x) < halfAx + halfBx;
  const overlapZ = Math.abs(posA.z - posB.z) < halfAz + halfBz;
  return overlapX && overlapZ;
}

/**
 * Solves object placement against registered WorldRuntime surfaces.
 * Never assumes a global ground plane exists unless `allowVoidPlane` is explicitly enabled.
 */
export function solvePlacement(
  world: WorldRuntime,
  query: PlacementQuery,
): PlacementSolution {
  const x = query.snapEnabled
    ? snapCoordinate(query.worldX, query.snapStep)
    : query.worldX;
  const z = query.snapEnabled
    ? snapCoordinate(query.worldZ, query.snapStep)
    : query.worldZ;

  const capability = query.requiredSurfaceCapability ?? 'placeable';
  const surfaceSample = world.sampleSurfaceAt(x, z, capability);

  let baseY: number | null = null;
  let surfaceId: string | null = null;

  if (surfaceSample) {
    baseY = surfaceSample.y;
    surfaceId = surfaceSample.surface.id;
  } else if (typeof query.surfaceHitY === 'number' && Number.isFinite(query.surfaceHitY)) {
    baseY = query.surfaceHitY;
  } else if (query.allowVoidPlane) {
    baseY = 0;
  }

  if (baseY === null) {
    return {
      valid: false,
      reason: 'No registered placeable surface at target coordinates (enable Void Plane or place a Terrain/Surface first).',
      position: { x, y: 0, z },
      surfaceId: null,
      collidingEntityIds: [],
    };
  }

  const finalY = computePivotRestY(baseY, query.footprint.y, query.scale.y, query.pivot);
  const candidatePos: Vec3 = { x, y: finalY, z };

  const collidingEntityIds: string[] = [];
  if (query.checkCollisions) {
    const searchRadius = Math.max(query.footprint.x * query.scale.x, query.footprint.z * query.scale.z) + 10;
    const nearbyIds = world.spatial.queryRadius(x, z, searchRadius);
    for (const id of nearbyIds) {
      if (id === query.ignoreEntityId) continue;
      const other: WorldEntity | undefined = world.getEntity(id);
      if (!other || !other.visible) continue;
      // Do not collide with ground/surface patches themselves
      if (other.surfaceCapabilities && other.surfaceCapabilities.includes('terrain')) continue;
      if (other.surfaceCapabilities && other.surfaceCapabilities.includes('road')) continue;
      if (
        aabbOverlapXZ(
          candidatePos,
          query.footprint,
          query.scale,
          other.transform.position,
          other.footprint,
          other.transform.scale,
        )
      ) {
        collidingEntityIds.push(other.id);
      }
    }
  }

  return {
    valid: collidingEntityIds.length === 0,
    reason:
      collidingEntityIds.length > 0
        ? `Overlaps with ${collidingEntityIds.length} placed object(s)`
        : undefined,
    position: candidatePos,
    surfaceId,
    collidingEntityIds,
  };
}
