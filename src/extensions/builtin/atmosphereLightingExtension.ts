import type { ProceduralMeshPartSpec } from '../../core/types';
import { NOVERA_EXTENSION_API_VERSION, type NoveraExtension } from '../ExtensionAPI';
import { buildGroupFromPartSpecs } from '../ProceduralMeshBuilder';

function bollardLightParts(): ProceduralMeshPartSpec[] {
  return [
    {
      kind: 'cylinder',
      args: [0.15, 0.17, 0.85, 12],
      position: { x: 0, y: 0.425, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#272c35',
      roughness: 0.4,
      metalness: 0.82,
    },
    {
      kind: 'cylinder',
      args: [0.13, 0.13, 0.16, 12],
      position: { x: 0, y: 0.92, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#fef3c7',
      roughness: 0.2,
      metalness: 0.05,
      emissive: '#fcd34d',
      emissiveIntensity: 1.35,
    },
    {
      kind: 'cylinder',
      args: [0.16, 0.16, 0.08, 12],
      position: { x: 0, y: 1.04, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#272c35',
      roughness: 0.35,
      metalness: 0.85,
    },
  ];
}

export const atmosphereLightingExtension: NoveraExtension = {
  manifest: {
    id: 'novera.atmosphere-lighting',
    name: 'Atmosphere & Lighting Tools',
    version: '1.0.0',
    apiVersion: NOVERA_EXTENSION_API_VERSION,
    author: 'NOVERA Studio',
    description:
      'Time-of-day atmosphere presets (Clear Day, Golden Hour, Overcast, Night City) and architectural bollard lights.',
    categories: ['Lighting', 'Environment'],
    capabilities: ['assets', 'environment', 'lighting', 'tools'],
  },
  activate(ctx) {
    ctx.registerAsset({
      id: 'plaza-bollard-light',
      name: 'Plaza Bollard Light',
      category: 'Lighting',
      description: 'Low architectural walkway bollard with warm local illumination.',
      iconColor: '#fcd34d',
      footprint: { x: 0.4, y: 1.1, z: 0.4 },
      pivot: 'bottom-center',
      defaultProperties: {},
      defaultLocalLights: [
        {
          id: 'bollard-glow',
          type: 'point',
          color: '#ffd98a',
          intensity: 3.2,
          distance: 10,
          decay: 2,
          offset: { x: 0, y: 0.95, z: 0 },
          enabled: true,
        },
      ],
      buildMesh: (bCtx) =>
        buildGroupFromPartSpecs(
          bollardLightParts(),
          bCtx.acquireGeometry,
          bCtx.acquireMaterial,
          bCtx.entity.materialOverride,
          'bollard',
        ),
      createSnapshot: () => ({
        footprint: { x: 0.4, y: 1.1, z: 0.4 },
        pivot: 'bottom-center',
        parts: bollardLightParts(),
      }),
    });

    ctx.registerTool({
      id: 'preset-clear-day',
      label: 'Atmosphere: Clear Day',
      description: 'Activates procedural sky dome, crisp warm sunlight, and subtle atmospheric fog.',
      action: () => {
        ctx.updateEnvironment({
          enabled: true,
          preset: 'clear-day',
          skyDomeEnabled: true,
          sunEnabled: true,
          sunElevation: 42,
          sunAzimuth: 140,
          sunIntensity: 2.8,
          sunColor: '#fff7e8',
          hemiIntensity: 0.9,
          skyColor: '#88baf0',
          groundColor: '#3a4236',
          fogEnabled: true,
          fogDensity: 0.0014,
          fogColor: '#b7d4ec',
          shadowsEnabled: true,
          exposure: 0.68,
        });
      },
    });

    ctx.registerTool({
      id: 'preset-golden-hour',
      label: 'Atmosphere: Golden Hour',
      description: 'Low-angle warm amber sunset lighting ideal for architectural Reels.',
      action: () => {
        ctx.updateEnvironment({
          enabled: true,
          preset: 'golden-hour',
          skyDomeEnabled: true,
          sunEnabled: true,
          sunElevation: 9,
          sunAzimuth: 225,
          sunIntensity: 2.9,
          sunColor: '#ffb770',
          hemiIntensity: 0.68,
          skyColor: '#e8a87c',
          groundColor: '#2d2633',
          fogEnabled: true,
          fogDensity: 0.0022,
          fogColor: '#c98e6b',
          shadowsEnabled: true,
          exposure: 0.76,
        });
      },
    });

    ctx.registerTool({
      id: 'preset-night-city',
      label: 'Atmosphere: Night City',
      description: 'Moonlit night sky highlighting street lamps, building windows, and vehicle lights.',
      action: () => {
        ctx.updateEnvironment({
          enabled: true,
          preset: 'night-city',
          skyDomeEnabled: false,
          backgroundColor: '#090d16',
          sunEnabled: true,
          sunElevation: 22,
          sunAzimuth: 60,
          sunIntensity: 0.32,
          sunColor: '#9ab4e8',
          hemiIntensity: 0.25,
          skyColor: '#1e2c4a',
          groundColor: '#0c1018',
          fogEnabled: true,
          fogDensity: 0.0032,
          fogColor: '#0b101b',
          shadowsEnabled: true,
          exposure: 1.15,
        });
      },
    });

    ctx.registerTool({
      id: 'preset-empty-studio',
      label: 'Atmosphere: Empty Studio',
      description: 'Returns lighting to neutral dark void studio without sky dome or fog.',
      action: () => {
        ctx.updateEnvironment({
          enabled: false,
          preset: 'empty-studio',
          skyDomeEnabled: false,
          backgroundColor: '#0d0f13',
          sunEnabled: true,
          sunElevation: 38,
          sunAzimuth: 135,
          sunIntensity: 1.8,
          sunColor: '#fff5e4',
          hemiIntensity: 0.55,
          skyColor: '#8fb4dc',
          groundColor: '#252932',
          fogEnabled: false,
          exposure: 1.08,
        });
      },
    });
  },
};
