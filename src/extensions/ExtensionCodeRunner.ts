import {
  NOVERA_EXTENSION_API_VERSION,
  type CustomExtensionPackage,
  type ExtensionManifest,
  type NoveraExtension,
  type NoveraExtensionContext,
} from './ExtensionAPI';

/**
 * Transforms lightweight ESM-style extension code into an executable module
 * returning `{ activate, deactivate }` without needing a bundler step.
 */
function transformExtensionModuleCode(source: string): string {
  let code = source;

  // Support `export async function activate` / `export function activate`
  code = code.replace(
    /\bexport\s+(async\s+)?function\s+(activate|deactivate)\b/g,
    '$1function $2',
  );
  // Support `export const activate = ...` / `export let ...`
  code = code.replace(
    /\bexport\s+(const|let|var)\s+(activate|deactivate)\b/g,
    '$1 $2',
  );
  // Support `export default { ... }`
  code = code.replace(/\bexport\s+default\s+/g, 'const __defaultExport = ');

  return `
    "use strict";
    const module = { exports: {} };
    const exports = module.exports;
    ${code}
    const __resolved =
      typeof __defaultExport !== 'undefined'
        ? __defaultExport
        : (module.exports && (module.exports.default || module.exports));
    const __activate =
      (typeof activate === 'function' ? activate : null) ||
      (__resolved && typeof __resolved.activate === 'function' ? __resolved.activate : null);
    const __deactivate =
      (typeof deactivate === 'function' ? deactivate : null) ||
      (__resolved && typeof __resolved.deactivate === 'function' ? __resolved.deactivate : null);
    return { activate: __activate, deactivate: __deactivate };
  `;
}

export interface CompiledExtensionResult {
  ok: true;
  extension: NoveraExtension;
}

export interface CompiledExtensionError {
  ok: false;
  error: string;
}

export function compileExtensionFromSource(
  manifest: ExtensionManifest,
  sourceCode: string,
): CompiledExtensionResult | CompiledExtensionError {
  if (!sourceCode || !sourceCode.trim()) {
    return { ok: false, error: 'Extension code cannot be empty.' };
  }

  try {
    const wrapped = transformExtensionModuleCode(sourceCode);
    const factory = new Function(wrapped) as () => {
      activate: ((ctx: NoveraExtensionContext) => void | Promise<void>) | null;
      deactivate: (() => void | Promise<void>) | null;
    };
    const mod = factory();
    if (!mod || typeof mod.activate !== 'function') {
      return {
        ok: false,
        error: 'Extension must define `export function activate(novera) { ... }` or `function activate(novera) { ... }`.',
      };
    }

    return {
      ok: true,
      extension: {
        manifest,
        code: sourceCode,
        activate: mod.activate,
        deactivate: typeof mod.deactivate === 'function' ? mod.deactivate : undefined,
      },
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Extracts optional `// @manifest { ... }` header from a standalone .js extension file.
 */
export function parseJsExtensionFile(
  fileName: string,
  content: string,
): { manifest: ExtensionManifest; code: string } {
  const headerMatch = /\/\*\s*@manifest\s+([\s\S]*?)\*\//m.exec(content);
  if (headerMatch) {
    const parsed = JSON.parse(headerMatch[1]) as Partial<ExtensionManifest>;
    return {
      manifest: normalizeManifest(parsed, fileName),
      code: content,
    };
  }

  const lineMatch = /^\s*\/\/\s*@manifest\s+(\{.*\})\s*$/m.exec(content);
  if (lineMatch) {
    const parsed = JSON.parse(lineMatch[1]) as Partial<ExtensionManifest>;
    return {
      manifest: normalizeManifest(parsed, fileName),
      code: content,
    };
  }

  const baseName = fileName.replace(/\.(mjs|js|ts)$/i, '') || 'custom-extension';
  const safeId = `custom.${baseName.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')}`;
  return {
    manifest: {
      id: safeId,
      name: baseName,
      version: '1.0.0',
      apiVersion: NOVERA_EXTENSION_API_VERSION,
      author: 'Creator',
      description: `Imported from ${fileName}`,
      capabilities: ['assets', 'tools'],
    },
    code: content,
  };
}

export function normalizeManifest(
  raw: Partial<ExtensionManifest>,
  fallbackName = 'Custom Extension',
): ExtensionManifest {
  const cleanId =
    typeof raw.id === 'string' && raw.id.trim()
      ? raw.id.trim()
      : `custom.${fallbackName.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')}`;
  return {
    id: cleanId,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : fallbackName,
    version: typeof raw.version === 'string' && raw.version.trim() ? raw.version.trim() : '1.0.0',
    apiVersion:
      typeof raw.apiVersion === 'string' && raw.apiVersion.trim()
        ? raw.apiVersion.trim()
        : NOVERA_EXTENSION_API_VERSION,
    author: typeof raw.author === 'string' && raw.author.trim() ? raw.author.trim() : 'Creator',
    description:
      typeof raw.description === 'string' ? raw.description : 'Programmable NOVERA extension.',
    categories: Array.isArray(raw.categories) ? raw.categories : [],
    capabilities: Array.isArray(raw.capabilities)
      ? raw.capabilities
      : ['assets', 'tools'],
    dependencies: Array.isArray(raw.dependencies) ? raw.dependencies : undefined,
  };
}

/**
 * Parses an imported file set (a folder containing manifest.json + index.js,
 * a .novera-ext.json package, or a standalone .js extension file).
 */
export async function importExtensionFromFiles(
  files: FileList | File[],
): Promise<{ manifest: ExtensionManifest; code: string; rawPackage?: CustomExtensionPackage }> {
  const list = Array.from(files);
  if (list.length === 0) {
    throw new Error('No files selected.');
  }

  // Case 1: Folder or multi-file import containing manifest.json + js entry
  const manifestFile = list.find((f) => f.name.toLowerCase() === 'manifest.json');
  if (manifestFile) {
    const manifestJson = JSON.parse(await manifestFile.text()) as Partial<ExtensionManifest>;
    const jsFile =
      list.find((f) => /^(index|main|extension)\.(mjs|js)$/i.test(f.name)) ??
      list.find((f) => /\.(mjs|js)$/i.test(f.name));

    if (!jsFile) {
      throw new Error(
        'Found manifest.json, but missing extension JavaScript entry (index.js, main.js, or *.js).',
      );
    }

    const code = await jsFile.text();
    const manifest = normalizeManifest(manifestJson, jsFile.name);
    return { manifest, code };
  }

  // Case 2: Single .json extension bundle
  if (list.length === 1 && /\.json$/i.test(list[0].name)) {
    const parsed = JSON.parse(await list[0].text()) as CustomExtensionPackage;
    if (!parsed || typeof parsed !== 'object' || !parsed.manifest) {
      throw new Error('JSON file must include a valid "manifest" object.');
    }
    const manifest = normalizeManifest(parsed.manifest, list[0].name);
    if (typeof parsed.code === 'string' && parsed.code.trim()) {
      return { manifest, code: parsed.code, rawPackage: parsed };
    }
    if (Array.isArray(parsed.assets) && parsed.assets.length > 0) {
      // Convert declarative JSON asset package into clean JS extension source so it is editable!
      const generatedCode = buildJsCodeFromDeclarativePackage({ ...parsed, manifest });
      return { manifest, code: generatedCode, rawPackage: parsed };
    }
    throw new Error('JSON package must contain either "code" or "assets".');
  }

  // Case 3: Single .js/.mjs extension file
  const singleJs = list.find((f) => /\.(mjs|js)$/i.test(f.name));
  if (singleJs) {
    const text = await singleJs.text();
    return parseJsExtensionFile(singleJs.name, text);
  }

  throw new Error(
    'Unsupported import. Select a folder with manifest.json + index.js, a .js extension file, or a .json extension package.',
  );
}

export function buildJsCodeFromDeclarativePackage(pkg: CustomExtensionPackage): string {
  const assetsLiteral = JSON.stringify(pkg.assets ?? [], null, 2);
  return `// Auto-imported declarative NOVERA extension
const ASSETS = ${assetsLiteral};

export function activate(novera) {
  const { THREE } = novera;
  for (const spec of ASSETS) {
    novera.registerAsset({
      id: spec.id,
      name: spec.name,
      category: spec.category || 'Custom',
      description: spec.description || '',
      iconColor: spec.iconColor || '#60a5fa',
      footprint: spec.footprint || { x: 2, y: 2, z: 2 },
      pivot: spec.pivot || 'bottom-center',
      defaultProperties: {},
      surfaceCapabilities: spec.surfaceCapabilities,
      defaultLocalLights: spec.localLights,
      buildMesh() {
        const group = new THREE.Group();
        for (const p of spec.parts || []) {
          let geo;
          const a = p.args || [];
          if (p.kind === 'cylinder') geo = new THREE.CylinderGeometry(a[0] ?? 0.5, a[1] ?? 0.5, a[2] ?? 1, a[3] ?? 16);
          else if (p.kind === 'cone') geo = new THREE.ConeGeometry(a[0] ?? 0.5, a[1] ?? 1, a[2] ?? 14);
          else if (p.kind === 'sphere') geo = new THREE.SphereGeometry(a[0] ?? 0.5, a[1] ?? 16, a[2] ?? 12);
          else geo = new THREE.BoxGeometry(a[0] ?? 1, a[1] ?? 1, a[2] ?? 1);
          const mat = new THREE.MeshStandardMaterial({
            color: p.color || '#cbd5e1',
            roughness: p.roughness ?? 0.6,
            metalness: p.metalness ?? 0.1,
          });
          const mesh = new THREE.Mesh(geo, mat);
          mesh.position.set(p.position?.x || 0, p.position?.y || 0, p.position?.z || 0);
          mesh.rotation.set(p.rotation?.x || 0, p.rotation?.y || 0, p.rotation?.z || 0);
          mesh.scale.set(p.scale?.x ?? 1, p.scale?.y ?? 1, p.scale?.z ?? 1);
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          group.add(mesh);
        }
        return group;
      },
    });
  }
}
`;
}
