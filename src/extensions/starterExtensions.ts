import { NOVERA_EXTENSION_API_VERSION, type StoredExtensionPackage } from './ExtensionAPI';

export const NEW_EXTENSION_TEMPLATE_CODE = `// Write your own NOVERA extension using novera.THREE, novera.world, and novera.environment
export function activate(novera) {
  const { THREE, world } = novera;

  function buildMonument() {
    const group = new THREE.Group();
    const base = new THREE.Mesh(
      new THREE.BoxGeometry(4, 1, 4),
      new THREE.MeshStandardMaterial({ color: '#475569', roughness: 0.8 }),
    );
    base.position.y = 0.5;
    base.castShadow = true;
    base.receiveShadow = true;

    const spire = new THREE.Mesh(
      new THREE.CylinderGeometry(0.45, 0.9, 6, 8),
      new THREE.MeshStandardMaterial({ color: '#e2e8f0', roughness: 0.35, metalness: 0.2 }),
    );
    spire.position.y = 4;
    spire.castShadow = true;

    const beacon = new THREE.Mesh(
      new THREE.SphereGeometry(0.45, 16, 12),
      new THREE.MeshStandardMaterial({
        color: '#fde68a',
        emissive: '#f59e0b',
        emissiveIntensity: 1.4,
      }),
    );
    beacon.position.y = 7.4;

    const light = new THREE.PointLight('#fbbf24', 4, 18, 2);
    light.position.set(0, 7.4, 0);

    group.add(base, spire, beacon, light);
    return group;
  }

  // Spawn an object directly when this extension runs:
  const y = world.sampleSurface(0, 0) ?? 0;
  world.add(buildMonument(), {
    id: 'monument-1',
    name: 'Civic Obelisk',
    category: 'Landmarks',
    position: [0, y, 0],
  });

  // Or register an interactive action button in the Extensions panel:
  novera.registerTool({
    id: 'spawn-random',
    label: 'Add Obelisk Nearby',
    description: 'Spawns another obelisk at a random nearby spot.',
    action() {
      const rx = Math.round((Math.random() - 0.5) * 28);
      const rz = Math.round((Math.random() - 0.5) * 28);
      const sy = world.sampleSurface(rx, rz) ?? 0;
      world.add(buildMonument(), {
        name: 'Civic Obelisk',
        category: 'Landmarks',
        position: [rx, sy, rz],
      });
    },
  });
}
`;

export const STARTER_EXTENSIONS: StoredExtensionPackage[] = [
  {
    manifest: {
      id: 'novera.terrain',
      name: 'Terrain & Ground',
      version: '1.0.0',
      apiVersion: NOVERA_EXTENSION_API_VERSION,
      author: 'NOVERA',
      description: 'Adds expandable grass meadow, rolling hills, concrete plaza, and water surfaces.',
      capabilities: ['assets', 'surfaces', 'tools'],
    },
    enabled: false,
    builtIn: true,
    updatedAt: 0,
    code: `export function activate(novera) {
  const { THREE, world } = novera;

  function makeMeadow(size = 64) {
    const g = new THREE.Group();
    const top = new THREE.Mesh(
      new THREE.BoxGeometry(size, 0.3, size),
      new THREE.MeshStandardMaterial({ color: '#4d7c4f', roughness: 0.92, metalness: 0.02 }),
    );
    top.position.y = -0.15;
    top.receiveShadow = true;
    const base = new THREE.Mesh(
      new THREE.BoxGeometry(size, 0.8, size),
      new THREE.MeshStandardMaterial({ color: '#5c4938', roughness: 0.95 }),
    );
    base.position.y = -0.7;
    g.add(top, base);
    return g;
  }

  function makeHills(size = 64) {
    const geo = new THREE.PlaneGeometry(size, size, 28, 28);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const h = Math.sin(x * 0.11) * Math.cos(z * 0.11) * 2.2 + Math.sin((x + z) * 0.07) * 1.1 + 1.8;
      pos.setY(i, Math.max(0, h));
    }
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(
      geo,
      new THREE.MeshStandardMaterial({ color: '#558450', roughness: 0.9, metalness: 0.02 }),
    );
    mesh.receiveShadow = true;
    return mesh;
  }

  function makeWater(size = 48) {
    const g = new THREE.Group();
    const basin = new THREE.Mesh(
      new THREE.BoxGeometry(size, 0.4, size),
      new THREE.MeshStandardMaterial({ color: '#1e3a5f', roughness: 0.25, metalness: 0.15 }),
    );
    basin.position.y = -0.2;
    basin.receiveShadow = true;
    g.add(basin);
    return g;
  }

  novera.registerTool({
    id: 'add-meadow-origin',
    label: 'Add 64m Meadow at Origin',
    description: 'Places a 64x64m grass terrain patch at (0, 0, 0).',
    action() {
      world.add(makeMeadow(64), {
        id: 'meadow-origin',
        name: 'Meadow Ground (64m)',
        category: 'Terrain',
        position: [0, 0, 0],
        surface: ['placeable', 'terrain', 'walkable'],
        getHeightAt: () => 0,
      });
    },
  });

  novera.registerTool({
    id: 'add-hills-east',
    label: 'Expand East with Hills',
    description: 'Places procedural rolling hills at (64, 0, 0).',
    action() {
      world.add(makeHills(64), {
        id: 'hills-east',
        name: 'Rolling Hills (64m)',
        category: 'Terrain',
        position: [64, 0, 0],
        surface: ['placeable', 'terrain'],
        getHeightAt: (wx, wz) => {
          const lx = wx - 64;
          const lz = wz;
          return Math.max(
            0,
            Math.sin(lx * 0.11) * Math.cos(lz * 0.11) * 2.2 + Math.sin((lx + lz) * 0.07) * 1.1 + 1.8,
          );
        },
      });
    },
  });

  novera.registerAsset({
    id: 'meadow-64',
    name: 'Meadow Ground (64m)',
    category: 'Terrain',
    description: 'Tap anywhere in the world to place a 64x64m grass ground patch.',
    iconColor: '#4d7c4f',
    footprint: { x: 64, y: 0.5, z: 64 },
    pivot: 'origin',
    defaultProperties: {},
    surfaceCapabilities: ['placeable', 'terrain', 'walkable'],
    buildMesh: () => makeMeadow(64),
    createSurface: (ent) => ({
      id: 'surf_' + ent.id,
      entityId: ent.id,
      label: ent.name,
      capabilities: ['placeable', 'terrain', 'walkable'],
      bounds: {
        minX: ent.transform.position.x - 32,
        maxX: ent.transform.position.x + 32,
        minY: ent.transform.position.y - 1,
        maxY: ent.transform.position.y,
        minZ: ent.transform.position.z - 32,
        maxZ: ent.transform.position.z + 32,
      },
      getHeightAt: () => ent.transform.position.y,
    }),
  });

  novera.registerAsset({
    id: 'water-48',
    name: 'Harbor Water (48m)',
    category: 'Water',
    description: 'Reflective water plane for lakes or coastline expansion.',
    iconColor: '#1e3a5f',
    footprint: { x: 48, y: 0.4, z: 48 },
    pivot: 'origin',
    defaultProperties: {},
    surfaceCapabilities: ['water'],
    buildMesh: () => makeWater(48),
  });
}
`,
  },
  {
    manifest: {
      id: 'novera.buildings',
      name: 'Buildings & Civic',
      version: '1.0.0',
      apiVersion: NOVERA_EXTENSION_API_VERSION,
      author: 'NOVERA',
      description: 'Composite townhouses, neighborhood schoolhouses, and high-rise towers.',
      capabilities: ['assets', 'lighting'],
    },
    enabled: false,
    builtIn: true,
    updatedAt: 0,
    code: `export function activate(novera) {
  const { THREE } = novera;

  function makeTownhouse() {
    const g = new THREE.Group();
    const plinth = new THREE.Mesh(
      new THREE.BoxGeometry(6.4, 0.4, 7.6),
      new THREE.MeshStandardMaterial({ color: '#6b7280', roughness: 0.9 }),
    );
    plinth.position.y = 0.2;
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(5.8, 5.6, 6.8),
      new THREE.MeshStandardMaterial({ color: '#e5dfd3', roughness: 0.85 }),
    );
    body.position.y = 3.2;
    body.castShadow = true;
    body.receiveShadow = true;
    const roof = new THREE.Mesh(
      new THREE.ConeGeometry(4.8, 2.2, 4),
      new THREE.MeshStandardMaterial({ color: '#475569', roughness: 0.72 }),
    );
    roof.position.y = 7.1;
    roof.rotation.y = Math.PI / 4;
    roof.castShadow = true;
    const door = new THREE.Mesh(
      new THREE.BoxGeometry(1.1, 2.2, 0.2),
      new THREE.MeshStandardMaterial({ color: '#78350f', roughness: 0.65 }),
    );
    door.position.set(0, 1.5, 3.45);
    const winMat = new THREE.MeshStandardMaterial({ color: '#93c5fd', roughness: 0.15, metalness: 0.2 });
    const win1 = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1.3, 0.16), winMat);
    win1.position.set(-1.5, 4.2, 3.45);
    const win2 = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1.3, 0.16), winMat);
    win2.position.set(1.5, 4.2, 3.45);
    const porchLight = new THREE.PointLight('#fbbf24', 2.4, 10, 2);
    porchLight.position.set(0, 2.9, 4.1);
    g.add(plinth, body, roof, door, win1, win2, porchLight);
    return g;
  }

  function makeSchool() {
    const g = new THREE.Group();
    const main = new THREE.Mesh(
      new THREE.BoxGeometry(16, 6.5, 9),
      new THREE.MeshStandardMaterial({ color: '#9a4f40', roughness: 0.88 }),
    );
    main.position.y = 3.25;
    main.castShadow = true;
    main.receiveShadow = true;
    const trim = new THREE.Mesh(
      new THREE.BoxGeometry(16.6, 0.5, 9.6),
      new THREE.MeshStandardMaterial({ color: '#e2e8f0', roughness: 0.6 }),
    );
    trim.position.y = 6.75;
    const portico = new THREE.Mesh(
      new THREE.BoxGeometry(5, 4.4, 2.2),
      new THREE.MeshStandardMaterial({ color: '#f1f5f9', roughness: 0.5 }),
    );
    portico.position.set(0, 2.2, 5.2);
    portico.castShadow = true;
    const tower = new THREE.Mesh(
      new THREE.BoxGeometry(2.6, 3.2, 2.6),
      new THREE.MeshStandardMaterial({ color: '#f8fafc', roughness: 0.5 }),
    );
    tower.position.set(0, 8.6, 0);
    const spire = new THREE.Mesh(
      new THREE.ConeGeometry(2.0, 2.6, 4),
      new THREE.MeshStandardMaterial({ color: '#334155', roughness: 0.4 }),
    );
    spire.position.set(0, 11.4, 0);
    spire.rotation.y = Math.PI / 4;
    g.add(main, trim, portico, tower, spire);
    return g;
  }

  novera.registerAsset({
    id: 'townhouse',
    name: 'Modern Townhouse',
    category: 'Buildings',
    description: 'Two-story residential house with pitched roof and warm porch light.',
    iconColor: '#e5dfd3',
    footprint: { x: 6.4, y: 8.2, z: 7.6 },
    pivot: 'bottom-center',
    defaultProperties: {},
    buildMesh: makeTownhouse,
  });

  novera.registerAsset({
    id: 'schoolhouse',
    name: 'Civic Schoolhouse',
    category: 'Buildings',
    description: 'Brick neighborhood school with entry portico and clock tower.',
    iconColor: '#9a4f40',
    footprint: { x: 16.6, y: 12.7, z: 11.2 },
    pivot: 'bottom-center',
    defaultProperties: {},
    buildMesh: makeSchool,
  });
}
`,
  },
  {
    manifest: {
      id: 'novera.streetscape',
      name: 'Roads, Trees & Props',
      version: '1.0.0',
      apiVersion: NOVERA_EXTENSION_API_VERSION,
      author: 'NOVERA',
      description: 'Two-lane asphalt roads, broadleaf trees, vehicles, and street lamps.',
      capabilities: ['assets', 'surfaces', 'lighting'],
    },
    enabled: false,
    builtIn: true,
    updatedAt: 0,
    code: `export function activate(novera) {
  const { THREE } = novera;

  function makeRoad() {
    const g = new THREE.Group();
    const asphalt = new THREE.Mesh(
      new THREE.BoxGeometry(8, 0.14, 16),
      new THREE.MeshStandardMaterial({ color: '#272a30', roughness: 0.88 }),
    );
    asphalt.position.y = 0.07;
    asphalt.receiveShadow = true;
    const stripeMat = new THREE.MeshStandardMaterial({ color: '#facc15', roughness: 0.6 });
    for (let z = -6; z <= 6; z += 4) {
      const dash = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.03, 1.8), stripeMat);
      dash.position.set(0, 0.15, z);
      g.add(dash);
    }
    const walkMat = new THREE.MeshStandardMaterial({ color: '#9ca3af', roughness: 0.85 });
    const leftWalk = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.22, 16), walkMat);
    leftWalk.position.set(-4.7, 0.11, 0);
    const rightWalk = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.22, 16), walkMat);
    rightWalk.position.set(4.7, 0.11, 0);
    g.add(asphalt, leftWalk, rightWalk);
    return g;
  }

  function makeTree() {
    const g = new THREE.Group();
    const trunk = new THREE.Mesh(
      new THREE.CylinderGeometry(0.22, 0.34, 2.6, 10),
      new THREE.MeshStandardMaterial({ color: '#6b4f3a', roughness: 0.92 }),
    );
    trunk.position.y = 1.3;
    trunk.castShadow = true;
    const leafMat = new THREE.MeshStandardMaterial({ color: '#3b7a3e', roughness: 0.84 });
    const c1 = new THREE.Mesh(new THREE.SphereGeometry(1.45, 14, 10), leafMat);
    c1.position.set(0, 3.3, 0);
    c1.castShadow = true;
    const c2 = new THREE.Mesh(new THREE.SphereGeometry(1.05, 12, 9), leafMat);
    c2.position.set(0.75, 2.85, 0.45);
    c2.castShadow = true;
    g.add(trunk, c1, c2);
    return g;
  }

  function makeStreetLamp() {
    const g = new THREE.Group();
    const poleMat = new THREE.MeshStandardMaterial({ color: '#1f2937', roughness: 0.4, metalness: 0.8 });
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.12, 4.6, 10), poleMat);
    pole.position.y = 2.3;
    pole.castShadow = true;
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.08, 0.08), poleMat);
    arm.position.set(0.45, 4.55, 0);
    const bulb = new THREE.Mesh(
      new THREE.SphereGeometry(0.22, 12, 10),
      new THREE.MeshStandardMaterial({ color: '#fef3c7', emissive: '#fbbf24', emissiveIntensity: 1.5 }),
    );
    bulb.position.set(0.85, 4.4, 0);
    const light = new THREE.PointLight('#ffd27d', 4.5, 18, 2);
    light.position.set(0.85, 4.2, 0);
    g.add(pole, arm, bulb, light);
    return g;
  }

  novera.registerAsset({
    id: 'road-16m',
    name: 'Two-Lane Road (16m)',
    category: 'Roads',
    description: 'Asphalt two-lane road with dashed markings and sidewalks.',
    iconColor: '#374151',
    footprint: { x: 10.8, y: 0.25, z: 16 },
    pivot: 'bottom-center',
    defaultProperties: {},
    surfaceCapabilities: ['road', 'placeable', 'walkable'],
    buildMesh: makeRoad,
  });

  novera.registerAsset({
    id: 'broadleaf-tree',
    name: 'Broadleaf Tree',
    category: 'Vegetation',
    description: 'Multi-crown deciduous park and street tree.',
    iconColor: '#3b7a3e',
    footprint: { x: 2.8, y: 4.8, z: 2.8 },
    pivot: 'bottom-center',
    defaultProperties: {},
    buildMesh: makeTree,
  });

  novera.registerAsset({
    id: 'street-lamp',
    name: 'Street Lamp',
    category: 'Lighting',
    description: 'Cast-iron street lamp with warm local PointLight.',
    iconColor: '#fbbf24',
    footprint: { x: 1.1, y: 4.7, z: 0.6 },
    pivot: 'bottom-center',
    defaultProperties: {},
    buildMesh: makeStreetLamp,
  });
}
`,
  },
  {
    manifest: {
      id: 'novera.atmosphere',
      name: 'Sky & Lighting',
      version: '1.0.0',
      apiVersion: NOVERA_EXTENSION_API_VERSION,
      author: 'NOVERA',
      description: 'Configures the shared sky dome, sun angle, fog, and night atmosphere.',
      capabilities: ['environment', 'tools'],
    },
    enabled: false,
    builtIn: true,
    updatedAt: 0,
    code: `export function activate(novera) {
  novera.registerTool({
    id: 'clear-day',
    label: 'Clear Day Sky',
    description: 'Activates procedural daylight sky dome, sunlight, and subtle horizon fog.',
    action() {
      novera.environment.set({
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

  novera.registerTool({
    id: 'golden-hour',
    label: 'Golden Hour Sunset',
    description: 'Low-angle warm amber sunset sky and long shadows.',
    action() {
      novera.environment.set({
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

  novera.registerTool({
    id: 'night-city',
    label: 'Night Lighting',
    description: 'Dark moonlit sky highlighting street lamps and local lights.',
    action() {
      novera.environment.set({
        enabled: true,
        preset: 'night-city',
        skyDomeEnabled: false,
        backgroundColor: '#070a12',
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
        exposure: 1.12,
      });
    },
  });

  novera.registerTool({
    id: 'reset-sky',
    label: 'Reset to Empty Void',
    description: 'Restores the neutral empty studio void with no sky dome or fog.',
    action() {
      novera.environment.reset();
    },
  });
}
`,
  },
];
