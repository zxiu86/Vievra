import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MTLLoader } from 'three/addons/loaders/MTLLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';

const ADDON_REGISTRY: Record<string, Record<string, unknown>> = {
  'three/addons/loaders/GLTFLoader.js': { GLTFLoader },
  'three/examples/jsm/loaders/GLTFLoader.js': { GLTFLoader },
  'three/addons/loaders/OBJLoader.js': { OBJLoader },
  'three/examples/jsm/loaders/OBJLoader.js': { OBJLoader },
  'three/addons/loaders/MTLLoader.js': { MTLLoader },
  'three/examples/jsm/loaders/MTLLoader.js': { MTLLoader },
  'three/addons/loaders/FBXLoader.js': { FBXLoader },
  'three/examples/jsm/loaders/FBXLoader.js': { FBXLoader },
  'three/addons/loaders/DRACOLoader.js': { DRACOLoader },
  'three/examples/jsm/loaders/DRACOLoader.js': { DRACOLoader },
  'three/addons/loaders/RGBELoader.js': { RGBELoader },
  'three/examples/jsm/loaders/RGBELoader.js': { RGBELoader },
  'three/addons/controls/OrbitControls.js': { OrbitControls },
  'three/examples/jsm/controls/OrbitControls.js': { OrbitControls },
};

const LAZY_ADDON_LOADERS: Record<string, () => Promise<Record<string, unknown>>> = {
  'environments/RoomEnvironment.js': () =>
    import('three/addons/environments/RoomEnvironment.js') as Promise<Record<string, unknown>>,
  'objects/Sky.js': () =>
    import('three/addons/objects/Sky.js') as Promise<Record<string, unknown>>,
  'objects/Water.js': () =>
    import('three/addons/objects/Water.js') as Promise<Record<string, unknown>>,
  'postprocessing/EffectComposer.js': () =>
    import('three/addons/postprocessing/EffectComposer.js') as Promise<Record<string, unknown>>,
  'postprocessing/RenderPass.js': () =>
    import('three/addons/postprocessing/RenderPass.js') as Promise<Record<string, unknown>>,
  'postprocessing/UnrealBloomPass.js': () =>
    import('three/addons/postprocessing/UnrealBloomPass.js') as Promise<Record<string, unknown>>,
  'postprocessing/OutputPass.js': () =>
    import('three/addons/postprocessing/OutputPass.js') as Promise<Record<string, unknown>>,
  'utils/BufferGeometryUtils.js': () =>
    import('three/addons/utils/BufferGeometryUtils.js') as Promise<Record<string, unknown>>,
  'loaders/FontLoader.js': () =>
    import('three/addons/loaders/FontLoader.js') as Promise<Record<string, unknown>>,
  'geometries/TextGeometry.js': () =>
    import('three/addons/geometries/TextGeometry.js') as Promise<Record<string, unknown>>,
  'loaders/KTX2Loader.js': () =>
    import('three/addons/loaders/KTX2Loader.js') as Promise<Record<string, unknown>>,
  'loaders/SVGLoader.js': () =>
    import('three/addons/loaders/SVGLoader.js') as Promise<Record<string, unknown>>,
  'loaders/EXRLoader.js': () =>
    import('three/addons/loaders/EXRLoader.js') as Promise<Record<string, unknown>>,
  'loaders/STLLoader.js': () =>
    import('three/addons/loaders/STLLoader.js') as Promise<Record<string, unknown>>,
  'loaders/PLYLoader.js': () =>
    import('three/addons/loaders/PLYLoader.js') as Promise<Record<string, unknown>>,
  'loaders/ColladaLoader.js': () =>
    import('three/addons/loaders/ColladaLoader.js') as Promise<Record<string, unknown>>,
  'controls/TransformControls.js': () =>
    import('three/addons/controls/TransformControls.js') as Promise<Record<string, unknown>>,
  'controls/PointerLockControls.js': () =>
    import('three/addons/controls/PointerLockControls.js') as Promise<Record<string, unknown>>,
  'controls/FlyControls.js': () =>
    import('three/addons/controls/FlyControls.js') as Promise<Record<string, unknown>>,
};

export function isThreeBareSpecifier(spec: string): boolean {
  return (
    spec === 'three' ||
    spec.startsWith('three/addons/') ||
    spec.startsWith('three/examples/jsm/')
  );
}

export function resolveThreeAddonModule(spec: string): Record<string, unknown> | null {
  return ADDON_REGISTRY[spec] ?? null;
}

export async function resolveThreeAddonModuleAsync(
  spec: string,
): Promise<Record<string, unknown> | null> {
  const syncMod = ADDON_REGISTRY[spec];
  if (syncMod) return syncMod;

  const subPath = spec
    .replace(/^three\/addons\//, '')
    .replace(/^three\/examples\/jsm\//, '');
  const loader = LAZY_ADDON_LOADERS[subPath];
  if (!loader) return null;

  const mod = await loader();
  ADDON_REGISTRY[spec] = mod;
  return mod;
}
