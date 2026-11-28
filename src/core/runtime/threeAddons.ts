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

// Vite statically transforms `import.meta.glob(...)` calls into lazy code-split chunks for the
// full official `three/examples/jsm` / `three/addons` catalog (excluding files that import
// external CDN URLs directly so production builds stay self-contained). Wrapping in try/catch
// avoids `typeof import.meta.glob` (which stays undefined in browsers) while safely falling
// back to `{}` in Node.js test environments where Vite transforms do not run.
let GLOB_JSM_LOADERS: Record<string, () => Promise<Record<string, unknown>>> = {};
try {
  GLOB_JSM_LOADERS = import.meta.glob([
    '/node_modules/three/examples/jsm/**/*.js',
    '!/node_modules/three/examples/jsm/Addons.js',
    '!/node_modules/three/examples/jsm/loaders/TTFLoader.js',
    '!/node_modules/three/examples/jsm/libs/demuxer_mp4.js',
  ]) as Record<string, () => Promise<Record<string, unknown>>>;
} catch {
  GLOB_JSM_LOADERS = {};
}

export function isThreeBareSpecifier(spec: string): boolean {
  return (
    spec === 'three' ||
    spec.startsWith('three/addons/') ||
    spec.startsWith('three/examples/jsm/')
  );
}

export function isThreeAddonSpecifier(spec: string): boolean {
  return spec.startsWith('three/addons/') || spec.startsWith('three/examples/jsm/');
}

function normalizeAddonSubPath(spec: string): string {
  return spec
    .replace(/^three\/addons\//, '')
    .replace(/^three\/examples\/jsm\//, '');
}

export function resolveThreeAddonModule(spec: string): Record<string, unknown> | null {
  if (ADDON_REGISTRY[spec]) return ADDON_REGISTRY[spec];
  const subPath = normalizeAddonSubPath(spec);
  return (
    ADDON_REGISTRY[`three/addons/${subPath}`] ??
    ADDON_REGISTRY[`three/examples/jsm/${subPath}`] ??
    null
  );
}

export async function resolveThreeAddonModuleAsync(
  spec: string,
): Promise<Record<string, unknown> | null> {
  const syncMod = resolveThreeAddonModule(spec);
  if (syncMod) return syncMod;
  if (!isThreeAddonSpecifier(spec)) return null;

  const subPath = normalizeAddonSubPath(spec);
  const candidates = subPath.endsWith('.js') ? [subPath] : [subPath, `${subPath}.js`];

  let mod: Record<string, unknown> | null = null;
  for (const rel of candidates) {
    const globKey = `/node_modules/three/examples/jsm/${rel}`;
    const loader = GLOB_JSM_LOADERS[globKey];
    if (loader) {
      mod = await loader();
      break;
    }
  }

  // Node.js (`tsx --test`) fallback when Vite's `import.meta.glob` is not active
  if (!mod && Object.keys(GLOB_JSM_LOADERS).length === 0) {
    for (const rel of candidates) {
      try {
        mod = (await import(/* @vite-ignore */ `three/examples/jsm/${rel}`)) as Record<
          string,
          unknown
        >;
        break;
      } catch {
        // try next candidate
      }
    }
  }

  if (!mod) return null;
  ADDON_REGISTRY[spec] = mod;
  ADDON_REGISTRY[`three/addons/${subPath}`] = mod;
  ADDON_REGISTRY[`three/examples/jsm/${subPath}`] = mod;
  return mod;
}

export async function preloadThreeAddons(specs: Iterable<string>): Promise<void> {
  const tasks: Array<Promise<unknown>> = [];
  for (const spec of specs) {
    if (isThreeAddonSpecifier(spec) && !resolveThreeAddonModule(spec)) {
      tasks.push(resolveThreeAddonModuleAsync(spec));
    }
  }
  if (tasks.length > 0) {
    await Promise.all(tasks);
  }
}
