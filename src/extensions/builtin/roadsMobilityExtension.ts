import type { ProceduralMeshPartSpec, WorldEntity } from '../../core/types';
import { NOVERA_EXTENSION_API_VERSION, type NoveraExtension } from '../ExtensionAPI';
import { buildGroupFromPartSpecs } from '../ProceduralMeshBuilder';

function straightRoadParts(entity: WorldEntity): ProceduralMeshPartSpec[] {
  const length = Number(entity.properties.length ?? 16);
  const asphalt = entity.materialOverride?.primaryColor ?? '#282c34';
  const parts: ProceduralMeshPartSpec[] = [
    // Asphalt bed
    {
      kind: 'box',
      args: [8.0, 0.14, length],
      position: { x: 0, y: 0.07, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: asphalt,
      roughness: 0.88,
      metalness: 0.04,
      castShadow: false,
      receiveShadow: true,
    },
    // Left & right raised concrete sidewalks/curbs
    {
      kind: 'box',
      args: [1.3, 0.24, length],
      position: { x: -4.65, y: 0.12, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#868d98',
      roughness: 0.84,
      metalness: 0.04,
      castShadow: false,
      receiveShadow: true,
    },
    {
      kind: 'box',
      args: [1.3, 0.24, length],
      position: { x: 4.65, y: 0.12, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#868d98',
      roughness: 0.84,
      metalness: 0.04,
      castShadow: false,
      receiveShadow: true,
    },
  ];

  // Centerline dashes
  const dashCount = Math.max(2, Math.floor(length / 4));
  const step = length / dashCount;
  for (let i = 0; i < dashCount; i++) {
    const z = -length / 2 + step * (i + 0.5);
    parts.push({
      kind: 'box',
      args: [0.18, 0.02, Math.min(1.8, step * 0.48)],
      position: { x: 0, y: 0.15, z },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#e2b74b',
      roughness: 0.7,
      metalness: 0.02,
      castShadow: false,
      receiveShadow: true,
    });
  }
  return parts;
}

function intersectionParts(entity: WorldEntity): ProceduralMeshPartSpec[] {
  const asphalt = entity.materialOverride?.primaryColor ?? '#282c34';
  const parts: ProceduralMeshPartSpec[] = [
    {
      kind: 'box',
      args: [12.0, 0.14, 12.0],
      position: { x: 0, y: 0.07, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: asphalt,
      roughness: 0.88,
      metalness: 0.04,
      castShadow: false,
      receiveShadow: true,
    },
  ];

  // Four corner curb islands
  const corners = [
    [-5.0, -5.0],
    [5.0, -5.0],
    [-5.0, 5.0],
    [5.0, 5.0],
  ];
  for (const [cx, cz] of corners) {
    parts.push({
      kind: 'box',
      args: [2.0, 0.24, 2.0],
      position: { x: cx, y: 0.12, z: cz },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#868d98',
      roughness: 0.84,
      metalness: 0.04,
      castShadow: false,
      receiveShadow: true,
    });
  }

  // Crosswalk stripes on north/south edges
  for (let i = -2; i <= 2; i++) {
    parts.push({
      kind: 'box',
      args: [0.45, 0.02, 1.5],
      position: { x: i * 1.15, y: 0.15, z: 4.5 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#e5e7eb',
      roughness: 0.72,
      metalness: 0.02,
      castShadow: false,
      receiveShadow: true,
    });
    parts.push({
      kind: 'box',
      args: [0.45, 0.02, 1.5],
      position: { x: i * 1.15, y: 0.15, z: -4.5 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#e5e7eb',
      roughness: 0.72,
      metalness: 0.02,
      castShadow: false,
      receiveShadow: true,
    });
  }
  return parts;
}

function citySedanParts(entity: WorldEntity): ProceduralMeshPartSpec[] {
  const paint =
    entity.materialOverride?.primaryColor ?? String(entity.properties.paintColor ?? '#3b82f6');

  return [
    // Lower body chassis
    {
      kind: 'box',
      args: [1.85, 0.62, 4.2],
      position: { x: 0, y: 0.56, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: paint,
      roughness: 0.24,
      metalness: 0.65,
    },
    // Cabin greenhouse
    {
      kind: 'box',
      args: [1.62, 0.56, 2.2],
      position: { x: 0, y: 1.12, z: -0.15 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#1e293b',
      roughness: 0.12,
      metalness: 0.75,
    },
    // Roof cap
    {
      kind: 'box',
      args: [1.56, 0.08, 1.85],
      position: { x: 0, y: 1.42, z: -0.18 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: paint,
      roughness: 0.24,
      metalness: 0.65,
    },
    // Front headlights
    {
      kind: 'box',
      args: [1.5, 0.16, 0.1],
      position: { x: 0, y: 0.62, z: 2.11 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#fef9c3',
      roughness: 0.15,
      metalness: 0.2,
      emissive: '#fef08a',
      emissiveIntensity: 0.9,
    },
    // Rear taillights
    {
      kind: 'box',
      args: [1.5, 0.14, 0.1],
      position: { x: 0, y: 0.64, z: -2.11 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#ef4444',
      roughness: 0.25,
      metalness: 0.2,
      emissive: '#dc2626',
      emissiveIntensity: 0.75,
    },
    // 4 wheels
    ...([-0.88, 0.88] as const).flatMap((wx) =>
      ([-1.25, 1.25] as const).map(
        (wz): ProceduralMeshPartSpec => ({
          kind: 'cylinder',
          args: [0.34, 0.34, 0.24, 14],
          position: { x: wx, y: 0.34, z: wz },
          rotation: { x: 0, y: 0, z: Math.PI / 2 },
          scale: { x: 1, y: 1, z: 1 },
          color: '#1f2937',
          roughness: 0.82,
          metalness: 0.15,
        }),
      ),
    ),
  ];
}

function deliveryVanParts(entity: WorldEntity): ProceduralMeshPartSpec[] {
  const paint =
    entity.materialOverride?.primaryColor ?? String(entity.properties.paintColor ?? '#e2e8f0');

  return [
    // Cargo box
    {
      kind: 'box',
      args: [2.1, 1.85, 3.6],
      position: { x: 0, y: 1.32, z: -0.6 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: paint,
      roughness: 0.38,
      metalness: 0.25,
    },
    // Cab nose
    {
      kind: 'box',
      args: [2.02, 1.4, 1.45],
      position: { x: 0, y: 1.08, z: 1.85 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: paint,
      roughness: 0.34,
      metalness: 0.3,
    },
    // Windshield
    {
      kind: 'box',
      args: [1.82, 0.72, 0.14],
      position: { x: 0, y: 1.38, z: 2.55 },
      rotation: { x: -0.2, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#1e293b',
      roughness: 0.1,
      metalness: 0.8,
    },
    // Headlight bar
    {
      kind: 'box',
      args: [1.7, 0.16, 0.1],
      position: { x: 0, y: 0.64, z: 2.58 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#fef9c3',
      roughness: 0.2,
      metalness: 0.2,
      emissive: '#fde047',
      emissiveIntensity: 0.85,
    },
    // 4 wheels
    ...([-0.96, 0.96] as const).flatMap((wx) =>
      ([-1.6, 1.65] as const).map(
        (wz): ProceduralMeshPartSpec => ({
          kind: 'cylinder',
          args: [0.38, 0.38, 0.26, 14],
          position: { x: wx, y: 0.38, z: wz },
          rotation: { x: 0, y: 0, z: Math.PI / 2 },
          scale: { x: 1, y: 1, z: 1 },
          color: '#111827',
          roughness: 0.85,
          metalness: 0.1,
        }),
      ),
    ),
  ];
}

export const roadsMobilityExtension: NoveraExtension = {
  manifest: {
    id: 'novera.roads-mobility',
    name: 'Roads & Mobility',
    version: '1.0.0',
    apiVersion: NOVERA_EXTENSION_API_VERSION,
    author: 'NOVERA Studio',
    description:
      'Modular road segments, crosswalk intersections, and composite vehicles with local headlights.',
    categories: ['Roads', 'Vehicles'],
    capabilities: ['assets', 'surfaces', 'lighting'],
  },
  activate(ctx) {
    ctx.registerAsset({
      id: 'road-straight-16',
      name: 'Two-Lane Road (16m)',
      category: 'Roads',
      description: 'Asphalt two-lane street with sidewalks and dashed centerline.',
      iconColor: '#374151',
      footprint: { x: 10.6, y: 0.24, z: 16 },
      pivot: 'bottom-center',
      defaultProperties: { length: 16 },
      surfaceCapabilities: ['road', 'placeable', 'walkable', 'snap-target'],
      buildMesh: (bCtx) =>
        buildGroupFromPartSpecs(
          straightRoadParts(bCtx.entity),
          bCtx.acquireGeometry,
          bCtx.acquireMaterial,
          bCtx.entity.materialOverride,
          'road-16',
        ),
      createSurface: (entity: WorldEntity) => {
        const len = Number(entity.properties.length ?? 16) * entity.transform.scale.z;
        const halfX = (10.6 * entity.transform.scale.x) / 2;
        const halfZ = len / 2;
        const topY = entity.transform.position.y + 0.15 * entity.transform.scale.y;
        return {
          id: `surf_${entity.id}`,
          entityId: entity.id,
          label: entity.name,
          capabilities: ['road', 'placeable', 'walkable', 'snap-target'],
          bounds: {
            minX: entity.transform.position.x - halfX,
            maxX: entity.transform.position.x + halfX,
            minY: entity.transform.position.y,
            maxY: topY,
            minZ: entity.transform.position.z - halfZ,
            maxZ: entity.transform.position.z + halfZ,
          },
          getHeightAt: () => topY,
        };
      },
      createSnapshot: (entity) => ({
        footprint: { x: 10.6, y: 0.24, z: 16 },
        pivot: 'bottom-center',
        parts: straightRoadParts(entity),
      }),
    });

    ctx.registerAsset({
      id: 'road-intersection',
      name: '4-Way Intersection',
      category: 'Roads',
      description: 'Four-way urban junction with crosswalk markings and corner curbs.',
      iconColor: '#4b5563',
      footprint: { x: 12, y: 0.24, z: 12 },
      pivot: 'bottom-center',
      defaultProperties: {},
      surfaceCapabilities: ['road', 'placeable', 'walkable', 'snap-target'],
      buildMesh: (bCtx) =>
        buildGroupFromPartSpecs(
          intersectionParts(bCtx.entity),
          bCtx.acquireGeometry,
          bCtx.acquireMaterial,
          bCtx.entity.materialOverride,
          'road-int',
        ),
      createSurface: (entity: WorldEntity) => {
        const halfX = 6 * entity.transform.scale.x;
        const halfZ = 6 * entity.transform.scale.z;
        const topY = entity.transform.position.y + 0.15 * entity.transform.scale.y;
        return {
          id: `surf_${entity.id}`,
          entityId: entity.id,
          label: entity.name,
          capabilities: ['road', 'placeable', 'walkable', 'snap-target'],
          bounds: {
            minX: entity.transform.position.x - halfX,
            maxX: entity.transform.position.x + halfX,
            minY: entity.transform.position.y,
            maxY: topY,
            minZ: entity.transform.position.z - halfZ,
            maxZ: entity.transform.position.z + halfZ,
          },
          getHeightAt: () => topY,
        };
      },
      createSnapshot: (entity) => ({
        footprint: { x: 12, y: 0.24, z: 12 },
        pivot: 'bottom-center',
        parts: intersectionParts(entity),
      }),
    });

    ctx.registerAsset({
      id: 'city-sedan',
      name: 'City Sedan',
      category: 'Vehicles',
      description: 'Composite passenger vehicle with metallic paint, tires, and local headlight illumination.',
      iconColor: '#3b82f6',
      footprint: { x: 1.9, y: 1.5, z: 4.3 },
      pivot: 'bottom-center',
      defaultProperties: { paintColor: '#3b82f6' },
      inspectorSchema: [{ key: 'paintColor', label: 'Body Paint', type: 'color' }],
      defaultLocalLights: [
        {
          id: 'headlights',
          type: 'point',
          color: '#fffbeb',
          intensity: 3.0,
          distance: 14,
          decay: 2,
          offset: { x: 0, y: 0.7, z: 2.5 },
          enabled: true,
        },
      ],
      buildMesh: (bCtx) =>
        buildGroupFromPartSpecs(
          citySedanParts(bCtx.entity),
          bCtx.acquireGeometry,
          bCtx.acquireMaterial,
          bCtx.entity.materialOverride,
          'sedan',
        ),
      createSnapshot: (entity) => ({
        footprint: { x: 1.9, y: 1.5, z: 4.3 },
        pivot: 'bottom-center',
        parts: citySedanParts(entity),
      }),
    });

    ctx.registerAsset({
      id: 'delivery-van',
      name: 'City Delivery Van',
      category: 'Vehicles',
      description: 'Commercial cargo van for urban street life and logistics.',
      iconColor: '#cbd5e1',
      footprint: { x: 2.2, y: 2.3, z: 5.2 },
      pivot: 'bottom-center',
      defaultProperties: { paintColor: '#e2e8f0' },
      inspectorSchema: [{ key: 'paintColor', label: 'Body Paint', type: 'color' }],
      buildMesh: (bCtx) =>
        buildGroupFromPartSpecs(
          deliveryVanParts(bCtx.entity),
          bCtx.acquireGeometry,
          bCtx.acquireMaterial,
          bCtx.entity.materialOverride,
          'delivery-van',
        ),
      createSnapshot: (entity) => ({
        footprint: { x: 2.2, y: 2.3, z: 5.2 },
        pivot: 'bottom-center',
        parts: deliveryVanParts(entity),
      }),
    });
  },
};
