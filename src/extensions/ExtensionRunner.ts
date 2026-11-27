import type {
  ExtensionFile,
  ExtensionFileKind,
  ExtensionManifest,
  NoveraRuntimeContext,
  StoredExtension,
} from './ExtensionTypes';

export interface CompiledExtensionModule {
  activate: (ctx: NoveraRuntimeContext) => void | Promise<void>;
  deactivate?: () => void | Promise<void>;
}

export function inferFileKind(path: string): ExtensionFileKind {
  const lower = path.toLowerCase();
  if (lower.endsWith('.js') || lower.endsWith('.mjs')) return 'js';
  if (lower.endsWith('.json')) return 'json';
  return 'text';
}

export function validateManifest(manifest: unknown): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!manifest || typeof manifest !== 'object') {
    return { valid: false, errors: ['Manifest must be an object.'] };
  }
  const m = manifest as Partial<ExtensionManifest>;
  if (!m.id || typeof m.id !== 'string' || !/^[a-z0-9][a-z0-9._-]+$/i.test(m.id.trim())) {
    errors.push('Invalid extension id (use letters, numbers, dots, underscores, or dashes).');
  }
  if (!m.name || typeof m.name !== 'string' || !m.name.trim()) {
    errors.push('Missing extension name.');
  }
  if (!m.version || typeof m.version !== 'string' || !m.version.trim()) {
    errors.push('Missing extension version.');
  }
  if (!m.entry || typeof m.entry !== 'string' || !m.entry.trim()) {
    errors.push('Missing extension entry file (e.g., index.js).');
  }
  return { valid: errors.length === 0, errors };
}

export function normalizeManifest(
  raw: Partial<ExtensionManifest>,
  fallbackName = 'Custom Extension',
  fallbackEntry = 'index.js',
): ExtensionManifest {
  const cleanName =
    typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : fallbackName;
  const cleanId =
    typeof raw.id === 'string' && raw.id.trim()
      ? raw.id.trim()
      : `ext.${cleanName.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')}`;
  return {
    id: cleanId,
    name: cleanName,
    version: typeof raw.version === 'string' && raw.version.trim() ? raw.version.trim() : '1.0.0',
    author: typeof raw.author === 'string' && raw.author.trim() ? raw.author.trim() : 'User',
    description: typeof raw.description === 'string' ? raw.description : '',
    entry: typeof raw.entry === 'string' && raw.entry.trim() ? raw.entry.trim() : fallbackEntry,
  };
}

function resolveRelativePath(fromFile: string, spec: string): string {
  const cleanSpec = spec.replace(/^\.\//, '');
  const dirParts = fromFile.split('/').slice(0, -1);
  for (const part of cleanSpec.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') dirParts.pop();
    else dirParts.push(part);
  }
  return dirParts.join('/');
}

/**
 * Lightweight ES-module/CommonJS transformer so multi-file JS extensions
 * (including relative `import` / `export` across the extension's own files)
 * run natively in the browser without modifying user Three.js logic.
 */
function transformJsSource(source: string): string {
  let code = source;

  // Transform relative ES imports: `import x from './foo.js'` / `import { a, b as c } from './foo.js'`
  code = code.replace(
    /^\s*import\s+(\w+)\s+from\s+['"](\.[^'"]+)['"]\s*;?/gm,
    (_m, defName, spec) => `const ${defName} = (__require(${JSON.stringify(spec)}).default ?? __require(${JSON.stringify(spec)}));`,
  );
  code = code.replace(
    /^\s*import\s+\*\s+as\s+(\w+)\s+from\s+['"](\.[^'"]+)['"]\s*;?/gm,
    (_m, nsName, spec) => `const ${nsName} = __require(${JSON.stringify(spec)});`,
  );
  code = code.replace(
    /^\s*import\s+\{([^}]+)\}\s+from\s+['"](\.[^'"]+)['"]\s*;?/gm,
    (_m, specifiers, spec) => {
      const mapped = specifiers
        .split(',')
        .map((s: string) => s.trim().replace(/\s+as\s+/g, ': '))
        .join(', ');
      return `const { ${mapped} } = __require(${JSON.stringify(spec)});`;
    },
  );

  // Transform `export async function name` / `export function name`
  code = code.replace(
    /\bexport\s+(async\s+)?function\s+([A-Za-z_$][\w$]*)/g,
    (_m, asyncKw = '', fnName) =>
      `${asyncKw}function ${fnName}`,
  );
  // Collect exported function/variable declarations after top-level execution
  const exportedNames: string[] = [];
  const fnExportRe = /\bexport\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g;
  let match: RegExpExecArray | null;
  while ((match = fnExportRe.exec(source)) !== null) {
    exportedNames.push(match[1]);
  }
  const varExportRe = /\bexport\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g;
  while ((match = varExportRe.exec(source)) !== null) {
    exportedNames.push(match[1]);
  }

  code = code.replace(/\bexport\s+(const|let|var)\s+([A-Za-z_$][\w$]*)/g, '$1 $2');
  code = code.replace(/\bexport\s+class\s+([A-Za-z_$][\w$]*)/g, 'class $1');

  const classExportRe = /\bexport\s+class\s+([A-Za-z_$][\w$]*)/g;
  while ((match = classExportRe.exec(source)) !== null) {
    exportedNames.push(match[1]);
  }

  // Transform `export default ...`
  code = code.replace(/\bexport\s+default\s+/g, 'const __defaultExport = ');

  const exportLines = exportedNames
    .map((n) => `if (typeof ${n} !== 'undefined') exports.${n} = ${n};`)
    .join('\n');

  return `
    "use strict";
    const { THREE, scene, camera, renderer, controls, files, onUpdate, onDispose } = __runtime;
    ${code}
    ${exportLines}
    if (typeof __defaultExport !== 'undefined') {
      exports.default = __defaultExport;
    }
    if (typeof activate === 'function' && !exports.activate) exports.activate = activate;
    if (typeof deactivate === 'function' && !exports.deactivate) exports.deactivate = deactivate;
  `;
}

export function compileExtensionFiles(
  manifest: ExtensionManifest,
  files: Record<string, ExtensionFile>,
): { ok: true; module: CompiledExtensionModule } | { ok: false; error: string } {
  const entryFile = files[manifest.entry];
  if (!entryFile) {
    return { ok: false, error: `Entry file "${manifest.entry}" not found in extension files.` };
  }
  if (!entryFile.content.trim()) {
    return { ok: false, error: `Entry file "${manifest.entry}" is empty.` };
  }

  const moduleCache = new Map<string, Record<string, unknown>>();

  const loadModule = (
    filePath: string,
    runtime: NoveraRuntimeContext,
  ): Record<string, unknown> => {
    if (moduleCache.has(filePath)) {
      return moduleCache.get(filePath)!;
    }
    const file = files[filePath];
    if (!file) {
      throw new Error(`Module "${filePath}" not found in extension files.`);
    }
    if (file.kind === 'json') {
      const parsed = JSON.parse(file.content) as Record<string, unknown>;
      moduleCache.set(filePath, parsed);
      return parsed;
    }

    const module = { exports: {} as Record<string, unknown> };
    moduleCache.set(filePath, module.exports);

    const localRequire = (spec: string): Record<string, unknown> => {
      const resolved = resolveRelativePath(filePath, spec);
      if (files[resolved]) return loadModule(resolved, runtime);
      if (files[`${resolved}.js`]) return loadModule(`${resolved}.js`, runtime);
      if (files[`${resolved}.json`]) return loadModule(`${resolved}.json`, runtime);
      throw new Error(`Cannot resolve "${spec}" from "${filePath}".`);
    };

    const wrapped = transformJsSource(file.content);
    const fn = new Function(
      'module',
      'exports',
      'require',
      '__require',
      '__runtime',
      wrapped,
    ) as (
      m: { exports: Record<string, unknown> },
      e: Record<string, unknown>,
      req: (s: string) => Record<string, unknown>,
      lreq: (s: string) => Record<string, unknown>,
      rt: NoveraRuntimeContext,
    ) => void;

    fn(module, module.exports, localRequire, localRequire, runtime);
    return module.exports;
  };

  // Pre-validate syntax of every .js file before returning compiled runner
  try {
    for (const file of Object.values(files)) {
      if (file.kind === 'js') {
        const checkBody = transformJsSource(file.content);
        new Function('module', 'exports', 'require', '__require', '__runtime', checkBody);
      }
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  return {
    ok: true,
    module: {
      activate: async (ctx: NoveraRuntimeContext) => {
        const exportsObj = loadModule(manifest.entry, ctx);
        const def = exportsObj.default as
          | ((c: NoveraRuntimeContext) => void | Promise<void>)
          | { activate?: (c: NoveraRuntimeContext) => void | Promise<void> }
          | undefined;

        if (typeof exportsObj.activate === 'function') {
          await (exportsObj.activate as (c: NoveraRuntimeContext) => void | Promise<void>)(ctx);
        } else if (typeof def === 'function') {
          await def(ctx);
        } else if (def && typeof def.activate === 'function') {
          await def.activate(ctx);
        }
        // Note: top-level scripts without an explicit `activate()` already executed above with `scene`, `THREE`, etc.!
      },
      deactivate: async () => {
        const entryExports = moduleCache.get(manifest.entry);
        if (entryExports && typeof entryExports.deactivate === 'function') {
          await (entryExports.deactivate as () => void | Promise<void>)();
        }
      },
    },
  };
}

export function parseSingleJsFile(fileName: string, content: string): StoredExtension {
  let parsedManifest: Partial<ExtensionManifest> = {};
  const blockMatch = /\/\*\s*@manifest\s+([\s\S]*?)\*\//m.exec(content);
  const lineMatch = /^\s*\/\/\s*@manifest\s+(\{.*\})\s*$/m.exec(content);
  if (blockMatch) {
    parsedManifest = JSON.parse(blockMatch[1]) as Partial<ExtensionManifest>;
  } else if (lineMatch) {
    parsedManifest = JSON.parse(lineMatch[1]) as Partial<ExtensionManifest>;
  }

  const baseName = fileName.replace(/\.(mjs|js)$/i, '') || 'custom-extension';
  const entryName = fileName || 'index.js';
  const manifest = normalizeManifest(parsedManifest, baseName, entryName);
  const now = Date.now();
  const files: Record<string, ExtensionFile> = {
    [entryName]: {
      path: entryName,
      content,
      kind: 'js',
      updatedAt: now,
    },
  };

  return {
    manifest,
    files,
    versions: [{ version: manifest.version, manifest, files: structuredClone(files), savedAt: now }],
    enabled: false,
    updatedAt: now,
  };
}

export async function importExtensionFromFileList(
  fileList: FileList | File[],
): Promise<StoredExtension> {
  const list = Array.from(fileList);
  if (list.length === 0) {
    throw new Error('No files selected.');
  }

  // Case 1: Exported NOVERA extension package (.novera-ext.json or .json with manifest + files)
  if (list.length === 1 && /\.json$/i.test(list[0].name) && list[0].name.toLowerCase() !== 'manifest.json') {
    const raw = JSON.parse(await list[0].text()) as Partial<StoredExtension> & {
      code?: string;
    };
    if (!raw || typeof raw !== 'object' || !raw.manifest) {
      throw new Error('JSON package must contain a "manifest" object.');
    }
    const manifest = normalizeManifest(raw.manifest, list[0].name.replace(/\.json$/i, ''), 'index.js');
    const now = Date.now();
    let files: Record<string, ExtensionFile> = {};
    if (raw.files && typeof raw.files === 'object') {
      for (const [k, f] of Object.entries(raw.files)) {
        files[k] = {
          path: f.path || k,
          content: String(f.content ?? ''),
          kind: f.kind ?? inferFileKind(k),
          updatedAt: f.updatedAt ?? now,
        };
      }
    } else if (typeof raw.code === 'string') {
      files[manifest.entry] = {
        path: manifest.entry,
        content: raw.code,
        kind: 'js',
        updatedAt: now,
      };
    } else {
      throw new Error('Extension package must include "files" or "code".');
    }

    const versions = Array.isArray(raw.versions) && raw.versions.length > 0
      ? raw.versions
      : [{ version: manifest.version, manifest, files: structuredClone(files), savedAt: now }];

    return {
      manifest,
      files,
      versions,
      enabled: false,
      updatedAt: now,
    };
  }

  // Case 2: Multi-file folder or file selection containing manifest.json
  const manifestFile = list.find(
    (f) => f.name.toLowerCase() === 'manifest.json' || f.webkitRelativePath?.endsWith('/manifest.json'),
  );
  if (manifestFile) {
    const rawManifest = JSON.parse(await manifestFile.text()) as Partial<ExtensionManifest>;
    const now = Date.now();
    const files: Record<string, ExtensionFile> = {};

    // Strip common root folder prefix when imported via webkitdirectory
    const rootPrefix = manifestFile.webkitRelativePath
      ? manifestFile.webkitRelativePath.slice(0, manifestFile.webkitRelativePath.lastIndexOf('manifest.json'))
      : '';

    for (const file of list) {
      let relPath = file.webkitRelativePath || file.name;
      if (rootPrefix && relPath.startsWith(rootPrefix)) {
        relPath = relPath.slice(rootPrefix.length);
      }
      if (!relPath || relPath === 'manifest.json') continue;
      files[relPath] = {
        path: relPath,
        content: await file.text(),
        kind: inferFileKind(relPath),
        updatedAt: now,
      };
    }

    const defaultEntry =
      rawManifest.entry && files[rawManifest.entry]
        ? rawManifest.entry
        : Object.keys(files).find((p) => /^(index|main|extension)\.(mjs|js)$/i.test(p)) ??
          Object.keys(files).find((p) => /\.(mjs|js)$/i.test(p)) ??
          'index.js';

    if (!files[defaultEntry]) {
      throw new Error('Found manifest.json, but no JavaScript entry file was included.');
    }

    const manifest = normalizeManifest(rawManifest, defaultEntry, defaultEntry);
    return {
      manifest,
      files,
      versions: [{ version: manifest.version, manifest, files: structuredClone(files), savedAt: now }],
      enabled: false,
      updatedAt: now,
    };
  }

  // Case 3: Standalone .js / .mjs file (plus optional companion files)
  const jsFile = list.find((f) => /\.(mjs|js)$/i.test(f.name));
  if (jsFile) {
    const ext = parseSingleJsFile(jsFile.name, await jsFile.text());
    const now = Date.now();
    for (const f of list) {
      if (f === jsFile) continue;
      ext.files[f.name] = {
        path: f.name,
        content: await f.text(),
        kind: inferFileKind(f.name),
        updatedAt: now,
      };
    }
    ext.versions = [
      {
        version: ext.manifest.version,
        manifest: ext.manifest,
        files: structuredClone(ext.files),
        savedAt: now,
      },
    ];
    return ext;
  }

  throw new Error(
    'Unsupported extension format. Import a .js file, a .novera-ext.json package, or a folder with manifest.json.',
  );
}
