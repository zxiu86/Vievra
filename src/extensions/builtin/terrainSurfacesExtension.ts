import * as THREE from 'three';
import type { EntityGeometrySnapshot, ProceduralMeshPartSpec, WorldEntity } from '../../core/types';
import { NOVERA_EXTENSION_API_VERSION, type NoveraExtension } from '../ExtensionAPI';
import { createProceduralGrainTexture } from '../ProceduralMeshBuilder';

function evalHillHeight(localX: number, localZ: number, amplitude: number, seed: number): number {
  const f1 = Math.sin(localX * 0.08 + seed) * Math.cos(localZ * 0.075 - seed * 0.5);
  const f2 = Math.sin((localX + localZ) * 0.045 + seed * 1.7) * 0.6;
  const f3 = Math.cos(localX * 0.16 - localZ * 0.14) * 0.25;
  const raw = (f1 + f2 + f3 + 1.85) / 3.7; // ~0..1
  return Math.max(0, raw * amplitude);
}

function createTerrainPlaneSnapshot(
  width: number,
  depth: number,
  color: string,
  thickness = 0.4,
): EntityGeometrySnapshot {
  const parts: ProceduralMeshPartSpec[] = [
    {
      kind: 'box',
      args: [width, thickness, depth],
      position: { x: 0, y: -thickness / 2, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color,
      roughness: 0.92,
      metalness: 0.02,
      castShadow: false,
      receiveShadow: true,
    },
  ];
  return {
    footprint: { x: width, y: 0.05, z: depth },
    pivot: 'bottom-center',
    parts,
  };
}

export const terrainSurfacesExtension: NoveraExtension = {
  manifest: {
    id: 'novera.terrain-surfaces',
    name: 'Terrain & Surfaces',
    version: '1.0.0',
    apiVersion: NOVERA_EXTENSION_API_VERSION,
    author: 'NOVERA Studio',
    description:
      'Optional terrain patches, sculpted hills, urban plazas, and water basins with registered placeable surfaces.',
    categories: ['Terrain', 'Surfaces'],
    capabilities: ['assets', 'surfaces', 'tools'],
  },
  activate(ctx) {
    // 1. Flat Meadow Terrain Patch
    ctx.registerAsset({
      id: 'flat-meadow-64',
      name: 'Meadow Terrain (64m)',
      category: 'Terrain',
      description: 'Expandable flat grass terrain patch registering a placeable & buildable surface.',
      iconColor: '#4b7a47',
      footprint: { x: 64, y: 0.05, z: 64 },
      pivot: 'bottom-center',
      defaultProperties: {
        width: 64,
        depth: 64,
        baseColor: '#4b6e44',
      },
      inspectorSchema: [
        { key: 'width', label: 'Width (m)', type: 'number', min: 8, max: 256, step: 4 },
        { key: 'depth', label: 'Depth (m)', type: 'number', min: 8, max: 256, step: 4 },
        { key: 'baseColor', label: 'Surface Color', type: 'color' },
      ],
      surfaceCapabilities: ['placeable', 'buildable', 'walkable', 'terrain', 'snap-target'],
      buildMesh: (bCtx) => {
        const w = Number(bCtx.entity.properties.width ?? 64);
        const d = Number(bCtx.entity.properties.depth ?? 64);
        const color =
          bCtx.entity.materialOverride?.primaryColor ??
          String(bCtx.entity.properties.baseColor ?? '#4b6e44');

        const group = new THREE.Group();
        const geo = bCtx.acquireGeometry(`meadow-geo:${w}x${d}`, () => new THREE.BoxGeometry(w, 0.4, d));
        const bump = bCtx.acquireTexture('meadow-grain', () => createProceduralGrainTexture(101, 28, 8));
        const mat = bCtx.acquireMaterial(`meadow-mat:${color}`, () => {
          return new THREE.MeshStandardMaterial({
            color,
            roughness: 0.92,
            metalness: 0.02,
            bumpMap: bump,
            bumpScale: 0.08,
          });
        });

        const topMesh = new THREE.Mesh(geo, mat);
        topMesh.position.y = -0.2;
        topMesh.receiveShadow = true;
        topMesh.castShadow = false;
        topMesh.userData.managedGeoKey = `meadow-geo:${w}x${d}`;
        topMesh.userData.managedMatKey = `meadow-mat:${color}`;
        group.add(topMesh);

        // Sub-soil rim skirt for clean architectural cross-section
        const rimGeo = bCtx.acquireGeometry(
          `meadow-rim:${w}x${d}`,
          () => new THREE.BoxGeometry(w + 0.1, 0.45, d + 0.1),
        );
        const rimMat = bCtx.acquireMaterial(
          'meadow-subsoil-mat',
          () => new THREE.MeshStandardMaterial({ color: '#3b332b', roughness: 0.95, metalness: 0.0 }),
        );
        const rim = new THREE.Mesh(rimGeo, rimMat);
        rim.position.y = -0.62;
        rim.receiveShadow = true;
        group.add(rim);
        return group;
      },
      createSurface: (entity: WorldEntity) => {
        const w = Number(entity.properties.width ?? 64) * entity.transform.scale.x;
        const d = Number(entity.properties.depth ?? 64) * entity.transform.scale.z;
        const halfX = w / 2;
        const halfZ = d / 2;
        return {
          id: `surf_${entity.id}`,
          entityId: entity.id,
          label: entity.name,
          capabilities: ['placeable', 'buildable', 'walkable', 'terrain', 'snap-target'],
          bounds: {
            minX: entity.transform.position.x - halfX,
            maxX: entity.transform.position.x + halfX,
            minY: entity.transform.position.y - 0.5,
            maxY: entity.transform.position.y,
            minZ: entity.transform.position.z - halfZ,
            maxZ: entity.transform.position.z + halfZ,
          },
          getHeightAt: () => entity.transform.position.y,
        };
      },
      createSnapshot: (entity) =>
        createTerrainPlaneSnapshot(
          Number(entity.properties.width ?? 64),
          Number(entity.properties.depth ?? 64),
          String(entity.properties.baseColor ?? '#4b6e44'),
        ),
    });

    // 2. Sculpted Rolling Hills Patch
    ctx.registerAsset({
      id: 'rolling-hills-64',
      name: 'Rolling Hills (64m)',
      category: 'Terrain',
      description: 'Procedural rolling heightfield patch with elevation-aware surface snapping.',
      iconColor: '#5c8249',
      footprint: { x: 64, y: 6, z: 64 },
      pivot: 'bottom-center',
      defaultProperties: {
        width: 64,
        depth: 64,
        amplitude: 6,
        seed: 1.4,
      },
      inspectorSchema: [
        { key: 'amplitude', label: 'Hill Height (m)', type: 'number', min: 1, max: 24, step: 0.5 },
        { key: 'seed', label: 'Noise Seed', type: 'number', min: 0, max: 100, step: 0.2 },
      ],
      surfaceCapabilities: ['placeable', 'buildable', 'walkable', 'terrain', 'snap-target'],
      buildMesh: (bCtx) => {
        const w = Number(bCtx.entity.properties.width ?? 64);
        const d = Number(bCtx.entity.properties.depth ?? 64);
        const amp = Number(bCtx.entity.properties.amplitude ?? 6);
        const seed = Number(bCtx.entity.properties.seed ?? 1.4);

        const geoKey = `hills:${w}:${d}:${amp.toFixed(1)}:${seed.toFixed(1)}`;
        const geo = bCtx.acquireGeometry(geoKey, () => {
          const g = new THREE.PlaneGeometry(w, d, 32, 32);
          g.rotateX(-Math.PI / 2);
          const pos = g.attributes.position;
          const colors = new Float32Array(pos.count * 3);
          const lowCol = new THREE.Color('#44643d');
          const highCol = new THREE.Color('#6b854e');
          const tmp = new THREE.Color();

          for (let i = 0; i < pos.count; i++) {
            const lx = pos.getX(i);
            const lz = pos.getZ(i);
            const y = evalHillHeight(lx, lz, amp, seed);
            pos.setY(i, y);
            const t = Math.min(1, y / Math.max(0.5, amp));
            tmp.copy(lowCol).lerp(highCol, t);
            colors[i * 3] = tmp.r;
            colors[i * 3 + 1] = tmp.g;
            colors[i * 3 + 2] = tmp.b;
          }
          g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
          g.computeVertexNormals();
          return g;
        });

        const mat = bCtx.acquireMaterial(
          'hills-vertex-mat',
          () =>
            new THREE.MeshStandardMaterial({
              vertexColors: true,
              roughness: 0.9,
              metalness: 0.02,
            }),
        );

        const group = new THREE.Group();
        const mesh = new THREE.Mesh(geo, mat);
        mesh.receiveShadow = true;
        mesh.castShadow = true;
        mesh.userData.managedGeoKey = geoKey;
        mesh.userData.managedMatKey = 'hills-vertex-mat';
        group.add(mesh);
        return group;
      },
      createSurface: (entity: WorldEntity) => {
        const w = Number(entity.properties.width ?? 64) * entity.transform.scale.x;
        const d = Number(entity.properties.depth ?? 64) * entity.transform.scale.z;
        const amp = Number(entity.properties.amplitude ?? 6);
        const seed = Number(entity.properties.seed ?? 1.4);
        const halfX = w / 2;
        const halfZ = d / 2;
        return {
          id: `surf_${entity.id}`,
          entityId: entity.id,
          label: entity.name,
          capabilities: ['placeable', 'buildable', 'walkable', 'terrain', 'snap-target'],
          bounds: {
            minX: entity.transform.position.x - halfX,
            maxX: entity.transform.position.x + halfX,
            minY: entity.transform.position.y,
            maxY: entity.transform.position.y + amp * entity.transform.scale.y,
            minZ: entity.transform.position.z - halfZ,
            maxZ: entity.transform.position.z + halfZ,
          },
          getHeightAt: (wx, wz) => {
            const lx = (wx - entity.transform.position.x) / entity.transform.scale.x;
            const lz = (wz - entity.transform.position.z) / entity.transform.scale.z;
            return entity.transform.position.y + evalHillHeight(lx, lz, amp, seed) * entity.transform.scale.y;
          },
        };
      },
      createSnapshot: (entity) =>
        createTerrainPlaneSnapshot(
          Number(entity.properties.width ?? 64),
          Number(entity.properties.depth ?? 64),
          '#557847',
        ),
    });

    // 3. Concrete Urban Plaza Pad
    ctx.registerAsset({
      id: 'urban-plaza-24',
      name: 'Urban Plaza Pad (24m)',
      category: 'Terrain',
      description: 'Architectural concrete plaza slab with perimeter bevel curb for city blocks.',
      iconColor: '#6b7280',
      footprint: { x: 24, y: 0.2, z: 24 },
      pivot: 'bottom-center',
      defaultProperties: {
        width: 24,
        depth: 24,
        concreteColor: '#767c86',
      },
      inspectorSchema: [
        { key: 'width', label: 'Width (m)', type: 'number', min: 6, max: 120, step: 2 },
        { key: 'depth', label: 'Depth (m)', type: 'number', min: 6, max: 120, step: 2 },
        { key: 'concreteColor', label: 'Concrete Tint', type: 'color' },
      ],
      surfaceCapabilities: ['placeable', 'buildable', 'walkable', 'snap-target'],
      buildMesh: (bCtx) => {
        const w = Number(bCtx.entity.properties.width ?? 24);
        const d = Number(bCtx.entity.properties.depth ?? 24);
        const col =
          bCtx.entity.materialOverride?.primaryColor ??
          String(bCtx.entity.properties.concreteColor ?? '#767c86');

        const group = new THREE.Group();
        const slabGeo = bCtx.acquireGeometry(`plaza-slab:${w}x${d}`, () => new THREE.BoxGeometry(w, 0.2, d));
        const bump = bCtx.acquireTexture('concrete-grain', () => createProceduralGrainTexture(202, 22, 6));
        const slabMat = bCtx.acquireMaterial(`plaza-mat:${col}`, () => {
          return new THREE.MeshStandardMaterial({
            color: col,
            roughness: 0.85,
            metalness: 0.05,
            bumpMap: bump,
            bumpScale: 0.04,
          });
        });
        const slab = new THREE.Mesh(slabGeo, slabMat);
        slab.position.y = 0.1;
        slab.receiveShadow = true;
        slab.castShadow = true;
        group.add(slab);

        const trimGeo = bCtx.acquireGeometry(
          `plaza-trim:${w}x${d}`,
          () => new THREE.BoxGeometry(w + 0.4, 0.14, d + 0.4),
        );
        const trimMat = bCtx.acquireMaterial(
          'plaza-trim-mat',
          () => new THREE.MeshStandardMaterial({ color: '#4b525c', roughness: 0.78, metalness: 0.08 }),
        );
        const trim = new THREE.Mesh(trimGeo, trimMat);
        trim.position.y = 0.07;
        trim.receiveShadow = true;
        group.add(trim);
        return group;
      },
      createSurface: (entity: WorldEntity) => {
        const w = Number(entity.properties.width ?? 24) * entity.transform.scale.x;
        const d = Number(entity.properties.depth ?? 24) * entity.transform.scale.z;
        const halfX = w / 2;
        const halfZ = d / 2;
        const topY = entity.transform.position.y + 0.2 * entity.transform.scale.y;
        return {
          id: `surf_${entity.id}`,
          entityId: entity.id,
          label: entity.name,
          capabilities: ['placeable', 'buildable', 'walkable', 'snap-target'],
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
      createSnapshot: (entity) =>
        createTerrainPlaneSnapshot(
          Number(entity.properties.width ?? 24),
          Number(entity.properties.depth ?? 24),
          String(entity.properties.concreteColor ?? '#767c86'),
          0.2,
        ),
    });

    // 4. Water Basin Plane
    ctx.registerAsset({
      id: 'water-basin-48',
      name: 'Harbor Water Basin (48m)',
      category: 'Terrain',
      description: 'Reflective water basin with stone quay border.',
      iconColor: '#2563eb',
      footprint: { x: 48, y: 0.3, z: 48 },
      pivot: 'bottom-center',
      defaultProperties: { width: 48, depth: 48 },
      surfaceCapabilities: ['water'],
      buildMesh: (bCtx) => {
        const w = Number(bCtx.entity.properties.width ?? 48);
        const d = Number(bCtx.entity.properties.depth ?? 48);
        const group = new THREE.Group();

        const waterGeo = bCtx.acquireGeometry(`water:${w}x${d}`, () => new THREE.BoxGeometry(w, 0.25, d));
        const waterMat = bCtx.acquireMaterial(
          'water-pbr-mat',
          () =>
            new THREE.MeshStandardMaterial({
              color: '#1d4d73',
              roughness: 0.14,
              metalness: 0.35,
              transparent: true,
              opacity: 0.88,
            }),
        );
        const water = new THREE.Mesh(waterGeo, waterMat);
        water.position.y = -0.15;
        water.receiveShadow = true;
        group.add(water);

        const bedGeo = bCtx.acquireGeometry(`water-bed:${w}x${d}`, () => new THREE.BoxGeometry(w + 0.6, 0.2, d + 0.6));
        const bedMat = bCtx.acquireMaterial(
          'water-bed-mat',
          () => new THREE.MeshStandardMaterial({ color: '#1e293b', roughness: 0.9, metalness: 0.05 }),
        );
        const bed = new THREE.Mesh(bedGeo, bedMat);
        bed.position.y = -0.35;
        group.add(bed);
        return group;
      },
      createSnapshot: () => createTerrainPlaneSnapshot(48, 48, '#1d4d73', 0.25),
    });

    // Extension Tool: Quick-spawn starter 64x64 terrain at origin
    ctx.registerTool({
      id: 'spawn-origin-meadow',
      label: 'Add 64m Meadow at Origin',
      description: 'Creates a 64x64m terrain surface patch at (0,0,0) in the empty world.',
      action: () => {
        ctx.spawnEntityFromAsset('novera.terrain-surfaces:flat-meadow-64', { x: 0, y: 0, z: 0 });
      },
    });
  },
};
