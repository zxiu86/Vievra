import type { ProceduralMeshPartSpec, WorldEntity } from '../../core/types';
import { NOVERA_EXTENSION_API_VERSION, type NoveraExtension } from '../ExtensionAPI';
import { buildGroupFromPartSpecs } from '../ProceduralMeshBuilder';

function broadleafTreeParts(entity: WorldEntity): ProceduralMeshPartSpec[] {
  const leafColor =
    entity.materialOverride?.primaryColor ?? String(entity.properties.leafColor ?? '#3b6e3c');

  return [
    // Root flare
    {
      kind: 'cylinder',
      args: [0.28, 0.45, 0.4, 8],
      position: { x: 0, y: 0.2, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#5a4232',
      roughness: 0.92,
      metalness: 0.0,
    },
    // Trunk
    {
      kind: 'cylinder',
      args: [0.16, 0.28, 2.4, 10],
      position: { x: 0, y: 1.5, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#6b4e3b',
      roughness: 0.9,
      metalness: 0.0,
    },
    // Primary canopy crown
    {
      kind: 'sphere',
      args: [1.55, 14, 12],
      position: { x: 0, y: 3.4, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1.05, y: 0.9, z: 1.05 },
      color: leafColor,
      roughness: 0.85,
      metalness: 0.02,
    },
    // Secondary foliage clusters
    {
      kind: 'sphere',
      args: [1.05, 12, 10],
      position: { x: -0.9, y: 2.9, z: 0.55 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 0.9, z: 1 },
      color: leafColor,
      roughness: 0.88,
      metalness: 0.02,
    },
    {
      kind: 'sphere',
      args: [1.1, 12, 10],
      position: { x: 0.85, y: 3.1, z: -0.5 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 0.92, z: 1 },
      color: leafColor,
      roughness: 0.82,
      metalness: 0.02,
    },
  ];
}

function coniferPineParts(entity: WorldEntity): ProceduralMeshPartSpec[] {
  const needleColor =
    entity.materialOverride?.primaryColor ?? String(entity.properties.needleColor ?? '#285239');

  return [
    {
      kind: 'cylinder',
      args: [0.16, 0.26, 1.8, 8],
      position: { x: 0, y: 0.9, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#523b2c',
      roughness: 0.92,
      metalness: 0.0,
    },
    {
      kind: 'cone',
      args: [1.65, 2.2, 10],
      position: { x: 0, y: 2.4, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: needleColor,
      roughness: 0.88,
      metalness: 0.02,
    },
    {
      kind: 'cone',
      args: [1.3, 2.0, 10],
      position: { x: 0, y: 3.55, z: 0 },
      rotation: { x: 0, y: 0.3, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: needleColor,
      roughness: 0.86,
      metalness: 0.02,
    },
    {
      kind: 'cone',
      args: [0.9, 1.8, 10],
      position: { x: 0, y: 4.65, z: 0 },
      rotation: { x: 0, y: 0.6, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: needleColor,
      roughness: 0.84,
      metalness: 0.02,
    },
  ];
}

function streetLampParts(entity: WorldEntity): ProceduralMeshPartSpec[] {
  const metalColor =
    entity.materialOverride?.primaryColor ?? String(entity.properties.metalColor ?? '#272b33');

  return [
    // Stepped cast-iron plinth
    {
      kind: 'cylinder',
      args: [0.22, 0.32, 0.65, 10],
      position: { x: 0, y: 0.325, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: metalColor,
      roughness: 0.45,
      metalness: 0.78,
    },
    // Fluted post
    {
      kind: 'cylinder',
      args: [0.08, 0.12, 4.1, 10],
      position: { x: 0, y: 2.7, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: metalColor,
      roughness: 0.4,
      metalness: 0.82,
    },
    // Bracket arm
    {
      kind: 'box',
      args: [0.1, 0.1, 0.95],
      position: { x: 0, y: 4.65, z: 0.42 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: metalColor,
      roughness: 0.4,
      metalness: 0.82,
    },
    // Luminaire housing hood
    {
      kind: 'cone',
      args: [0.34, 0.24, 12],
      position: { x: 0, y: 4.78, z: 0.82 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: metalColor,
      roughness: 0.35,
      metalness: 0.85,
    },
    // Glowing bulb diffuser
    {
      kind: 'sphere',
      args: [0.18, 10, 10],
      position: { x: 0, y: 4.58, z: 0.82 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1.2, z: 1 },
      color: '#fef3c7',
      roughness: 0.15,
      metalness: 0.05,
      emissive: '#fbbf24',
      emissiveIntensity: 1.4,
    },
  ];
}

function parkBenchParts(): ProceduralMeshPartSpec[] {
  return [
    // Iron legs
    {
      kind: 'box',
      args: [0.1, 0.45, 0.56],
      position: { x: -0.78, y: 0.225, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#1f2937',
      roughness: 0.45,
      metalness: 0.8,
    },
    {
      kind: 'box',
      args: [0.1, 0.45, 0.56],
      position: { x: 0.78, y: 0.225, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#1f2937',
      roughness: 0.45,
      metalness: 0.8,
    },
    // Timber seat
    {
      kind: 'box',
      args: [1.8, 0.08, 0.58],
      position: { x: 0, y: 0.48, z: 0.04 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#9a6b43',
      roughness: 0.74,
      metalness: 0.04,
    },
    // Timber backrest
    {
      kind: 'box',
      args: [1.8, 0.42, 0.08],
      position: { x: 0, y: 0.76, z: -0.22 },
      rotation: { x: -0.15, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#9a6b43',
      roughness: 0.74,
      metalness: 0.04,
    },
  ];
}

export const vegetationPropsExtension: NoveraExtension = {
  manifest: {
    id: 'novera.vegetation-props',
    name: 'Vegetation & Street Props',
    version: '1.0.0',
    apiVersion: NOVERA_EXTENSION_API_VERSION,
    author: 'NOVERA Studio',
    description:
      'Trees, park benches, and cast-iron street lamps with genuine local point light illumination.',
    categories: ['Vegetation', 'Street Props', 'Lighting'],
    capabilities: ['assets', 'lighting'],
  },
  activate(ctx) {
    ctx.registerAsset({
      id: 'broadleaf-tree',
      name: 'Broadleaf Street Tree',
      category: 'Vegetation',
      description: 'Multi-crown deciduous park and boulevard tree.',
      iconColor: '#3b6e3c',
      footprint: { x: 3.2, y: 4.8, z: 3.2 },
      pivot: 'bottom-center',
      defaultProperties: { leafColor: '#3b6e3c' },
      inspectorSchema: [{ key: 'leafColor', label: 'Foliage Color', type: 'color' }],
      buildMesh: (bCtx) =>
        buildGroupFromPartSpecs(
          broadleafTreeParts(bCtx.entity),
          bCtx.acquireGeometry,
          bCtx.acquireMaterial,
          bCtx.entity.materialOverride,
          'broadleaf-tree',
        ),
      createSnapshot: (entity) => ({
        footprint: { x: 3.2, y: 4.8, z: 3.2 },
        pivot: 'bottom-center',
        parts: broadleafTreeParts(entity),
      }),
    });

    ctx.registerAsset({
      id: 'conifer-pine',
      name: 'Alpine Pine Tree',
      category: 'Vegetation',
      description: 'Tiered evergreen conifer suitable for parks and hillsides.',
      iconColor: '#285239',
      footprint: { x: 3.2, y: 5.6, z: 3.2 },
      pivot: 'bottom-center',
      defaultProperties: { needleColor: '#285239' },
      inspectorSchema: [{ key: 'needleColor', label: 'Needle Color', type: 'color' }],
      buildMesh: (bCtx) =>
        buildGroupFromPartSpecs(
          coniferPineParts(bCtx.entity),
          bCtx.acquireGeometry,
          bCtx.acquireMaterial,
          bCtx.entity.materialOverride,
          'pine-tree',
        ),
      createSnapshot: (entity) => ({
        footprint: { x: 3.2, y: 5.6, z: 3.2 },
        pivot: 'bottom-center',
        parts: coniferPineParts(entity),
      }),
    });

    ctx.registerAsset({
      id: 'street-lamp',
      name: 'Cast-Iron Street Lamp',
      category: 'Lighting',
      description: 'Urban street lamp with genuine local warm PointLight illumination.',
      iconColor: '#f59e0b',
      footprint: { x: 0.8, y: 4.9, z: 1.2 },
      pivot: 'bottom-center',
      defaultProperties: { metalColor: '#272b33' },
      inspectorSchema: [{ key: 'metalColor', label: 'Iron Finish', type: 'color' }],
      defaultLocalLights: [
        {
          id: 'lamp-bulb',
          type: 'point',
          color: '#ffcf75',
          intensity: 6.0,
          distance: 22,
          decay: 2,
          offset: { x: 0, y: 4.4, z: 0.82 },
          enabled: true,
        },
      ],
      buildMesh: (bCtx) =>
        buildGroupFromPartSpecs(
          streetLampParts(bCtx.entity),
          bCtx.acquireGeometry,
          bCtx.acquireMaterial,
          bCtx.entity.materialOverride,
          'street-lamp',
        ),
      createSnapshot: (entity) => ({
        footprint: { x: 0.8, y: 4.9, z: 1.2 },
        pivot: 'bottom-center',
        parts: streetLampParts(entity),
      }),
    });

    ctx.registerAsset({
      id: 'park-bench',
      name: 'Timber Park Bench',
      category: 'Street Props',
      description: 'Cast-iron and hardwood slatted public bench.',
      iconColor: '#9a6b43',
      footprint: { x: 1.9, y: 1.0, z: 0.7 },
      pivot: 'bottom-center',
      defaultProperties: {},
      buildMesh: (bCtx) =>
        buildGroupFromPartSpecs(
          parkBenchParts(),
          bCtx.acquireGeometry,
          bCtx.acquireMaterial,
          bCtx.entity.materialOverride,
          'park-bench',
        ),
      createSnapshot: () => ({
        footprint: { x: 1.9, y: 1.0, z: 0.7 },
        pivot: 'bottom-center',
        parts: parkBenchParts(),
      }),
    });
  },
};
