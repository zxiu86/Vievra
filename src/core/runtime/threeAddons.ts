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

export function resolveThreeAddonModule(spec: string): Record<string, unknown> | null {
  return ADDON_REGISTRY[spec] ?? null;
}
