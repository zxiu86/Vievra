import type { ProceduralMeshPartSpec, WorldEntity } from '../../core/types';
import { NOVERA_EXTENSION_API_VERSION, type NoveraExtension } from '../ExtensionAPI';
import { buildGroupFromPartSpecs } from '../ProceduralMeshBuilder';

function townhouseParts(entity: WorldEntity): ProceduralMeshPartSpec[] {
  const wallColor =
    entity.materialOverride?.primaryColor ?? String(entity.properties.wallColor ?? '#d6cfc2');
  const roofColor =
    entity.materialOverride?.accentColor ?? String(entity.properties.roofColor ?? '#444b57');

  return [
    // Plinth foundation
    {
      kind: 'box',
      args: [6.4, 0.45, 7.6],
      position: { x: 0, y: 0.225, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#575b63',
      roughness: 0.88,
      metalness: 0.04,
    },
    // Main two-story massing
    {
      kind: 'box',
      args: [6.0, 6.2, 7.0],
      position: { x: 0, y: 3.55, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: wallColor,
      roughness: 0.82,
      metalness: 0.02,
    },
    // Pitched hip roof prism (rotated 4-sided cone/cylinder)
    {
      kind: 'cone',
      args: [4.9, 2.2, 4],
      position: { x: 0, y: 7.75, z: 0 },
      rotation: { x: 0, y: Math.PI / 4, z: 0 },
      scale: { x: 1, y: 1, z: 1.14 },
      color: roofColor,
      roughness: 0.68,
      metalness: 0.08,
    },
    // Front entry steps & porch awning
    {
      kind: 'box',
      args: [2.2, 0.25, 1.4],
      position: { x: 0, y: 0.125, z: 4.1 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#6b707a',
      roughness: 0.85,
      metalness: 0.05,
    },
    {
      kind: 'box',
      args: [2.4, 0.18, 1.3],
      position: { x: 0, y: 2.8, z: 3.9 },
      rotation: { x: 0.08, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: roofColor,
      roughness: 0.5,
      metalness: 0.25,
    },
    // Front door
    {
      kind: 'box',
      args: [1.1, 2.1, 0.15],
      position: { x: 0, y: 1.5, z: 3.5 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#5a3928',
      roughness: 0.55,
      metalness: 0.05,
    },
    // Upper floor glazing ribbon
    {
      kind: 'box',
      args: [4.4, 1.45, 0.14],
      position: { x: 0, y: 5.0, z: 3.5 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#93c5fd',
      roughness: 0.12,
      metalness: 0.45,
      emissive: '#fbbf24',
      emissiveIntensity: 0.16,
    },
    // Side window bands
    {
      kind: 'box',
      args: [0.14, 1.4, 4.2],
      position: { x: 3.01, y: 5.0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#93c5fd',
      roughness: 0.12,
      metalness: 0.45,
    },
    // Chimney stack
    {
      kind: 'box',
      args: [0.75, 2.2, 0.75],
      position: { x: -1.8, y: 7.9, z: -1.5 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#7c5346',
      roughness: 0.9,
      metalness: 0.02,
    },
  ];
}

function cornerShopParts(entity: WorldEntity): ProceduralMeshPartSpec[] {
  const facadeColor =
    entity.materialOverride?.primaryColor ?? String(entity.properties.facadeColor ?? '#c97b5d');
  const awningColor =
    entity.materialOverride?.accentColor ?? String(entity.properties.awningColor ?? '#2f5d50');

  return [
    {
      kind: 'box',
      args: [8.4, 0.35, 8.4],
      position: { x: 0, y: 0.175, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#4e545c',
      roughness: 0.88,
      metalness: 0.05,
    },
    // Ground retail glazing core
    {
      kind: 'box',
      args: [7.6, 3.2, 7.6],
      position: { x: 0, y: 1.95, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#fef3c7',
      roughness: 0.15,
      metalness: 0.35,
      emissive: '#f59e0b',
      emissiveIntensity: 0.22,
    },
    // Corner masonry piers
    {
      kind: 'box',
      args: [8.0, 3.25, 1.0],
      position: { x: 0, y: 1.97, z: -3.5 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#3f444d',
      roughness: 0.85,
      metalness: 0.05,
    },
    // Upper apartment story
    {
      kind: 'box',
      args: [8.0, 4.0, 8.0],
      position: { x: 0, y: 5.55, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: facadeColor,
      roughness: 0.8,
      metalness: 0.03,
    },
    // Storefront awning
    {
      kind: 'box',
      args: [7.4, 0.25, 1.8],
      position: { x: 0, y: 3.4, z: 4.5 },
      rotation: { x: 0.22, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: awningColor,
      roughness: 0.65,
      metalness: 0.05,
    },
    // Upper windows
    {
      kind: 'box',
      args: [5.6, 1.5, 8.1],
      position: { x: 0, y: 5.7, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#93c5fd',
      roughness: 0.12,
      metalness: 0.5,
    },
    // Parapet cornice
    {
      kind: 'box',
      args: [8.4, 0.45, 8.4],
      position: { x: 0, y: 7.75, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#4b515b',
      roughness: 0.72,
      metalness: 0.1,
    },
    // Rooftop HVAC unit
    {
      kind: 'box',
      args: [1.8, 0.9, 1.6],
      position: { x: -1.8, y: 8.4, z: -1.4 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#9ca3af',
      roughness: 0.42,
      metalness: 0.65,
    },
  ];
}

function apartmentBlockParts(entity: WorldEntity): ProceduralMeshPartSpec[] {
  const bodyColor =
    entity.materialOverride?.primaryColor ?? String(entity.properties.bodyColor ?? '#b8b2a8');
  const trimColor =
    entity.materialOverride?.accentColor ?? String(entity.properties.trimColor ?? '#374151');

  const parts: ProceduralMeshPartSpec[] = [
    // Podium base
    {
      kind: 'box',
      args: [12.8, 3.2, 10.8],
      position: { x: 0, y: 1.6, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#4c525c',
      roughness: 0.85,
      metalness: 0.08,
    },
    // Main residential tower body
    {
      kind: 'box',
      args: [12.0, 12.0, 10.0],
      position: { x: 0, y: 9.2, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: bodyColor,
      roughness: 0.78,
      metalness: 0.04,
    },
    // Roof parapet
    {
      kind: 'box',
      args: [12.4, 0.6, 10.4],
      position: { x: 0, y: 15.5, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: trimColor,
      roughness: 0.65,
      metalness: 0.15,
    },
    // Mechanical penthouse
    {
      kind: 'box',
      args: [4.2, 2.0, 3.8],
      position: { x: 0, y: 16.8, z: -0.8 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#6b7280',
      roughness: 0.5,
      metalness: 0.45,
    },
  ];

  // Floor window & balcony slabs (4 levels)
  for (let floor = 0; floor < 4; floor++) {
    const y = 4.6 + floor * 2.8;
    parts.push({
      kind: 'box',
      args: [10.4, 1.35, 10.12],
      position: { x: 0, y, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#93c5fd',
      roughness: 0.12,
      metalness: 0.55,
      emissive: '#fef08a',
      emissiveIntensity: floor % 2 === 0 ? 0.14 : 0.05,
    });
    parts.push({
      kind: 'box',
      args: [4.6, 0.25, 1.1],
      position: { x: 2.6, y: y - 0.75, z: 5.5 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: trimColor,
      roughness: 0.55,
      metalness: 0.3,
    });
  }

  return parts;
}

function schoolhouseParts(entity: WorldEntity): ProceduralMeshPartSpec[] {
  const brickColor =
    entity.materialOverride?.primaryColor ?? String(entity.properties.brickColor ?? '#9e4f43');
  const roofColor =
    entity.materialOverride?.accentColor ?? String(entity.properties.roofColor ?? '#334155');

  return [
    // Stone steps plinth
    {
      kind: 'box',
      args: [18.4, 0.5, 11.4],
      position: { x: 0, y: 0.25, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#94a3b8',
      roughness: 0.86,
      metalness: 0.04,
    },
    // Main academic hall
    {
      kind: 'box',
      args: [17.6, 6.2, 10.4],
      position: { x: 0, y: 3.6, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: brickColor,
      roughness: 0.84,
      metalness: 0.02,
    },
    // Entry portico pediment + columns
    {
      kind: 'box',
      args: [5.4, 5.2, 1.8],
      position: { x: 0, y: 3.1, z: 5.9 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#e2e8f0',
      roughness: 0.72,
      metalness: 0.04,
    },
    {
      kind: 'cylinder',
      args: [0.24, 0.28, 4.6, 12],
      position: { x: -2.0, y: 2.8, z: 6.7 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#f1f5f9',
      roughness: 0.6,
      metalness: 0.05,
    },
    {
      kind: 'cylinder',
      args: [0.24, 0.28, 4.6, 12],
      position: { x: 2.0, y: 2.8, z: 6.7 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#f1f5f9',
      roughness: 0.6,
      metalness: 0.05,
    },
    // Classroom window bands
    {
      kind: 'box',
      args: [15.4, 2.2, 10.55],
      position: { x: 0, y: 4.1, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#bfdbfe',
      roughness: 0.14,
      metalness: 0.45,
      emissive: '#fef3c7',
      emissiveIntensity: 0.14,
    },
    // Roof cap
    {
      kind: 'box',
      args: [18.2, 0.7, 11.0],
      position: { x: 0, y: 7.05, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: roofColor,
      roughness: 0.65,
      metalness: 0.12,
    },
    // Clock cupola tower
    {
      kind: 'box',
      args: [2.8, 3.2, 2.8],
      position: { x: 0, y: 8.9, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#f1f5f9',
      roughness: 0.7,
      metalness: 0.05,
    },
    {
      kind: 'cone',
      args: [2.2, 2.6, 4],
      position: { x: 0, y: 11.8, z: 0 },
      rotation: { x: 0, y: Math.PI / 4, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: roofColor,
      roughness: 0.55,
      metalness: 0.25,
    },
  ];
}

function civicTowerParts(entity: WorldEntity): ProceduralMeshPartSpec[] {
  const glassColor =
    entity.materialOverride?.primaryColor ?? String(entity.properties.glassColor ?? '#60a5fa');
  const frameColor =
    entity.materialOverride?.accentColor ?? String(entity.properties.frameColor ?? '#1e293b');

  return [
    // Granite plaza base
    {
      kind: 'box',
      args: [14.6, 0.6, 14.6],
      position: { x: 0, y: 0.3, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#334155',
      roughness: 0.8,
      metalness: 0.12,
    },
    // Lower lobby podium
    {
      kind: 'box',
      args: [13.2, 4.4, 13.2],
      position: { x: 0, y: 2.8, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: frameColor,
      roughness: 0.38,
      metalness: 0.6,
    },
    // Mid-tier glass shaft
    {
      kind: 'box',
      args: [10.6, 18.0, 10.6],
      position: { x: 0, y: 14.0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: glassColor,
      roughness: 0.12,
      metalness: 0.72,
      emissive: '#38bdf8',
      emissiveIntensity: 0.1,
    },
    // Structural steel mullion fins
    {
      kind: 'box',
      args: [11.0, 18.2, 2.0],
      position: { x: 0, y: 14.0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: frameColor,
      roughness: 0.35,
      metalness: 0.75,
    },
    {
      kind: 'box',
      args: [2.0, 18.2, 11.0],
      position: { x: 0, y: 14.0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: frameColor,
      roughness: 0.35,
      metalness: 0.75,
    },
    // Stepped upper crown
    {
      kind: 'box',
      args: [7.6, 6.4, 7.6],
      position: { x: 0, y: 26.2, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: glassColor,
      roughness: 0.14,
      metalness: 0.75,
      emissive: '#e0f2fe',
      emissiveIntensity: 0.18,
    },
    // Spire mast
    {
      kind: 'cylinder',
      args: [0.12, 0.32, 5.2, 10],
      position: { x: 0, y: 32.0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#cbd5e1',
      roughness: 0.25,
      metalness: 0.88,
    },
  ];
}

export const urbanArchitectureExtension: NoveraExtension = {
  manifest: {
    id: 'novera.urban-architecture',
    name: 'Urban Architecture Pack',
    version: '1.0.0',
    apiVersion: NOVERA_EXTENSION_API_VERSION,
    author: 'NOVERA Studio',
    description:
      'Composite architectural buildings including townhouses, corner retail shops, apartments, schools, and civic towers.',
    categories: ['Buildings', 'Residential', 'Commercial', 'Civic'],
    capabilities: ['assets', 'inspector', 'lighting'],
  },
  activate(ctx) {
    ctx.registerAsset({
      id: 'modern-townhouse',
      name: 'Modern Townhouse',
      category: 'Buildings',
      description: 'Two-story residential townhouse with portico and warm entrance light.',
      iconColor: '#d6cfc2',
      footprint: { x: 6.4, y: 8.8, z: 7.6 },
      pivot: 'bottom-center',
      defaultProperties: { wallColor: '#d6cfc2', roofColor: '#444b57' },
      inspectorSchema: [
        { key: 'wallColor', label: 'Facade Color', type: 'color' },
        { key: 'roofColor', label: 'Roof Color', type: 'color' },
      ],
      defaultLocalLights: [
        {
          id: 'porch-light',
          type: 'point',
          color: '#ffcf87',
          intensity: 3.5,
          distance: 14,
          decay: 2,
          offset: { x: 0, y: 2.5, z: 4.3 },
          enabled: true,
        },
      ],
      buildMesh: (bCtx) =>
        buildGroupFromPartSpecs(
          townhouseParts(bCtx.entity),
          bCtx.acquireGeometry,
          bCtx.acquireMaterial,
          bCtx.entity.materialOverride,
          'townhouse',
        ),
      createSnapshot: (entity) => ({
        footprint: { x: 6.4, y: 8.8, z: 7.6 },
        pivot: 'bottom-center',
        parts: townhouseParts(entity),
      }),
    });

    ctx.registerAsset({
      id: 'corner-cafe',
      name: 'Corner Retail & Cafe',
      category: 'Buildings',
      description: 'Mixed-use ground retail shop with awning, upper flats, and storefront illumination.',
      iconColor: '#c97b5d',
      footprint: { x: 8.4, y: 8.8, z: 8.4 },
      pivot: 'bottom-center',
      defaultProperties: { facadeColor: '#c97b5d', awningColor: '#2f5d50' },
      inspectorSchema: [
        { key: 'facadeColor', label: 'Upper Facade', type: 'color' },
        { key: 'awningColor', label: 'Awning Color', type: 'color' },
      ],
      defaultLocalLights: [
        {
          id: 'storefront-light',
          type: 'point',
          color: '#ffd89b',
          intensity: 4.5,
          distance: 16,
          decay: 2,
          offset: { x: 0, y: 2.9, z: 4.9 },
          enabled: true,
        },
      ],
      buildMesh: (bCtx) =>
        buildGroupFromPartSpecs(
          cornerShopParts(bCtx.entity),
          bCtx.acquireGeometry,
          bCtx.acquireMaterial,
          bCtx.entity.materialOverride,
          'corner-cafe',
        ),
      createSnapshot: (entity) => ({
        footprint: { x: 8.4, y: 8.8, z: 8.4 },
        pivot: 'bottom-center',
        parts: cornerShopParts(entity),
      }),
    });

    ctx.registerAsset({
      id: 'apartment-block',
      name: 'Mid-Rise Apartment Block',
      category: 'Buildings',
      description: 'Five-story residential block with podium, balconies, and mechanical penthouse.',
      iconColor: '#b8b2a8',
      footprint: { x: 12.8, y: 17.8, z: 10.8 },
      pivot: 'bottom-center',
      defaultProperties: { bodyColor: '#b8b2a8', trimColor: '#374151' },
      inspectorSchema: [
        { key: 'bodyColor', label: 'Tower Material', type: 'color' },
        { key: 'trimColor', label: 'Balcony Trim', type: 'color' },
      ],
      buildMesh: (bCtx) =>
        buildGroupFromPartSpecs(
          apartmentBlockParts(bCtx.entity),
          bCtx.acquireGeometry,
          bCtx.acquireMaterial,
          bCtx.entity.materialOverride,
          'apartment-block',
        ),
      createSnapshot: (entity) => ({
        footprint: { x: 12.8, y: 17.8, z: 10.8 },
        pivot: 'bottom-center',
        parts: apartmentBlockParts(entity),
      }),
    });

    ctx.registerAsset({
      id: 'civic-schoolhouse',
      name: 'Civic Schoolhouse',
      category: 'Buildings',
      description: 'Brick neighborhood school with columned entry portico and clock cupola.',
      iconColor: '#9e4f43',
      footprint: { x: 18.4, y: 13.0, z: 11.4 },
      pivot: 'bottom-center',
      defaultProperties: { brickColor: '#9e4f43', roofColor: '#334155' },
      inspectorSchema: [
        { key: 'brickColor', label: 'Brickwork Color', type: 'color' },
        { key: 'roofColor', label: 'Roof Slate Color', type: 'color' },
      ],
      defaultLocalLights: [
        {
          id: 'portico-light',
          type: 'point',
          color: '#ffe4b5',
          intensity: 4.0,
          distance: 18,
          decay: 2,
          offset: { x: 0, y: 4.5, z: 6.4 },
          enabled: true,
        },
      ],
      buildMesh: (bCtx) =>
        buildGroupFromPartSpecs(
          schoolhouseParts(bCtx.entity),
          bCtx.acquireGeometry,
          bCtx.acquireMaterial,
          bCtx.entity.materialOverride,
          'schoolhouse',
        ),
      createSnapshot: (entity) => ({
        footprint: { x: 18.4, y: 13.0, z: 11.4 },
        pivot: 'bottom-center',
        parts: schoolhouseParts(entity),
      }),
    });

    ctx.registerAsset({
      id: 'glass-civic-tower',
      name: 'Glass Civic Tower',
      category: 'Buildings',
      description: 'High-rise curtain-wall skyscraper with structural fins and illuminated crown.',
      iconColor: '#60a5fa',
      footprint: { x: 14.6, y: 34.5, z: 14.6 },
      pivot: 'bottom-center',
      defaultProperties: { glassColor: '#60a5fa', frameColor: '#1e293b' },
      inspectorSchema: [
        { key: 'glassColor', label: 'Curtain Glass', type: 'color' },
        { key: 'frameColor', label: 'Steel Mullions', type: 'color' },
      ],
      buildMesh: (bCtx) =>
        buildGroupFromPartSpecs(
          civicTowerParts(bCtx.entity),
          bCtx.acquireGeometry,
          bCtx.acquireMaterial,
          bCtx.entity.materialOverride,
          'civic-tower',
        ),
      createSnapshot: (entity) => ({
        footprint: { x: 14.6, y: 34.5, z: 14.6 },
        pivot: 'bottom-center',
        parts: civicTowerParts(entity),
      }),
    });
  },
};
