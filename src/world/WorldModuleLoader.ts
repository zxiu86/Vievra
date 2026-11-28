import {
  isClassConstructor,
  resolveWorkspaceModulePathSafe,
  scanEsModule,
  type ScannedImportExportSpec,
  type ScannedModuleInfo,
} from '../core/runtime/moduleTransform';
import {
  isThreeBareSpecifier,
  resolveThreeAddonModuleAsync,
} from '../core/runtime/threeAddons';
import type { WorldWorkspaceData, WorldWorkspaceEntry } from '../core/types';
import type { NoveraRuntimeContext } from '../extensions/ExtensionTypes';
import { getFileExtension, isJavaScriptEntryCandidate } from './workspaceLogic';

export type WorldModuleErrorStage = 'loading' | 'resolving' | 'parsing' | 'execution';

export class WorldModuleError extends Error {
  readonly stage: WorldModuleErrorStage;
  readonly filePath: string;
  readonly line?: number;
  readonly column?: number;
  readonly importedBy?: string;

  constructor(params: {
    stage: WorldModuleErrorStage;
    filePath: string;
    message: string;
    line?: number;
    column?: number;
    importedBy?: string;
  }) {
    const loc =
      params.line !== undefined
        ? params.column !== undefined
          ? `:${params.line}:${params.column}`
          : `:${params.line}`
        : '';
    const parentPart = params.importedBy ? ` (imported by "${params.importedBy}")` : '';
    const stageLabel = params.stage.charAt(0).toUpperCase() + params.stage.slice(1);
    const formatted = `[${stageLabel}] "${params.filePath}"${loc}${parentPart}: ${params.message}`;
    super(formatted);
    this.name = 'WorldModuleError';
    this.stage = params.stage;
    this.filePath = params.filePath;
    this.line = params.line;
    this.column = params.column;
    this.importedBy = params.importedBy;
  }
}

interface RunBridgeEntry {
  ctx: NoveraRuntimeContext;
  globals: Record<string, unknown>;
  addons: Record<string, Record<string, unknown>>;
  jsonModules: Record<string, unknown>;
  assets: Record<string, string>;
  cycles: Record<string, Record<string, unknown>>;
  cycleUpdaters: Record<string, Array<() => void>>;
  importFrom: (fromFile: string, spec: string) => Promise<Record<string, unknown>>;
  syncCycle: (filePath: string, snapshot: Record<string, unknown>) => void;
}

const RUN_BRIDGE_GLOBAL_KEY = '__noveraWorldRuns';

function getRunBridgeStore(): Record<string, RunBridgeEntry> {
  const g = globalThis as Record<string, unknown>;
  if (!g[RUN_BRIDGE_GLOBAL_KEY] || typeof g[RUN_BRIDGE_GLOBAL_KEY] !== 'object') {
    g[RUN_BRIDGE_GLOBAL_KEY] = Object.create(null);
  }
  return g[RUN_BRIDGE_GLOBAL_KEY] as Record<string, RunBridgeEntry>;
}

const RUNTIME_CONTEXT_KEYS = [
  'THREE',
  'scene',
  'camera',
  'renderer',
  'controls',
  'files',
  'onUpdate',
  'onDispose',
] as const;

const SCOPED_GLOBAL_KEYS = [
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  'ResizeObserver',
  'MutationObserver',
  'IntersectionObserver',
  'WebSocket',
  'window',
  'document',
] as const;

const AsyncFunctionCtor = Object.getPrototypeOf(async function () {}).constructor as new (
  ...args: string[]
) => (...args: unknown[]) => Promise<unknown>;

function toBase64Utf8(text: string): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(text, 'utf8').toString('base64');
  }
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function createEsmModuleUrl(code: string, blobUrls: string[]): string {
  // Browser ESM natively imports blob: URLs; Node.js ESM loader requires data: URLs
  if (
    typeof document !== 'undefined' &&
    typeof Blob !== 'undefined' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  ) {
    const blob = new Blob([code], { type: 'text/javascript' });
    const url = URL.createObjectURL(blob);
    blobUrls.push(url);
    return url;
  }
  return `data:text/javascript;base64,${toBase64Utf8(code)}`;
}

function resolveWorkspaceEntry(
  entries: Record<string, WorldWorkspaceEntry>,
  fromFile: string,
  spec: string,
  line?: number,
): WorldWorkspaceEntry {
  const isRelative =
    spec.startsWith('./') || spec.startsWith('../') || spec.startsWith('/') || spec === '.' || spec === '..';
  if (!isRelative) {
    throw new WorldModuleError({
      stage: 'resolving',
      filePath: spec,
      line,
      importedBy: fromFile,
      message: `Unsupported bare module specifier "${spec}". Use relative paths (e.g. "./light.js") or "three" / "three/addons/...".`,
    });
  }

  const safePath = resolveWorkspaceModulePathSafe(fromFile, spec);
  if (!safePath.ok) {
    throw new WorldModuleError({
      stage: 'resolving',
      filePath: spec,
      line,
      importedBy: fromFile,
      message: safePath.reason,
    });
  }

  const base = safePath.path;
  const candidates = [
    base,
    `${base}.js`,
    `${base}.mjs`,
    `${base}.json`,
    `${base}/index.js`,
    `${base}/index.mjs`,
  ];

  for (const candidate of candidates) {
    const found = entries[candidate];
    if (found && found.type === 'file') {
      return found;
    }
  }

  throw new WorldModuleError({
    stage: 'resolving',
    filePath: spec,
    line,
    importedBy: fromFile,
    message: `File "${base}" was not found in the world workspace.`,
  });
}

function buildSyntaxValidationSource(source: string, info: ScannedModuleInfo): string {
  const replacements: Array<{ start: number; end: number; text: string }> = [];

  for (const imp of info.staticImports) {
    const stmt = source.slice(imp.statementStart, imp.statementEnd);
    const newlineCount = (stmt.match(/\n/g) || []).length;
    replacements.push({
      start: imp.statementStart,
      end: imp.statementEnd,
      text: newlineCount > 0 ? '\n'.repeat(newlineCount) : '',
    });
  }

  for (const exp of info.exportStripSpans) {
    replacements.push({
      start: exp.start,
      end: exp.end,
      text: exp.replacement,
    });
  }

  for (const meta of info.importMetaSpans) {
    replacements.push({
      start: meta.start,
      end: meta.end,
      text: '({url:""})',
    });
  }

  let out = source;
  replacements.sort((a, b) => b.start - a.start);
  for (const r of replacements) {
    out = out.slice(0, r.start) + r.text + out.slice(r.end);
  }

  return out;
}

function extractSyntaxLocation(err: unknown, source: string): { line?: number; column?: number } {
  if (err && typeof err === 'object') {
    const anyErr = err as { lineNumber?: number; columnNumber?: number; stack?: string };
    if (typeof anyErr.lineNumber === 'number' && Number.isFinite(anyErr.lineNumber)) {
      return {
        line: Math.max(1, anyErr.lineNumber),
        column: typeof anyErr.columnNumber === 'number' ? Math.max(1, anyErr.columnNumber) : undefined,
      };
    }
    if (typeof anyErr.stack === 'string') {
      // V8 Function wrapper shifts body by 2 lines in `(<anonymous>:line:col)` when exposed
      const m = /(?:<anonymous>|Function):(\d+):(\d+)/.exec(anyErr.stack);
      if (m) {
        const line = Math.max(1, Number(m[1]) - 2);
        return { line, column: Number(m[2]) };
      }
    }
  }

  // Fallback for unclosed or mismatched delimiters/strings/comments on SyntaxError
  const stack: Array<{ ch: string; line: number; col: number }> = [];
  let line = 1;
  let col = 0;
  let quote: string | null = null;
  let quoteStart: { line: number; col: number } | null = null;
  let inLineComment = false;
  let inBlockComment = false;
  let blockCommentStart: { line: number; col: number } | null = null;

  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    const next = source[i + 1];
    if (c === '\n') {
      line++;
      col = 0;
      inLineComment = false;
      continue;
    }
    col++;
    if (inLineComment) continue;
    if (inBlockComment) {
      if (c === '*' && next === '/') {
        inBlockComment = false;
        i++;
        col++;
      }
      continue;
    }
    if (quote) {
      if (c === '\\') {
        i++;
        col++;
        continue;
      }
      if (c === quote) {
        quote = null;
        quoteStart = null;
      }
      continue;
    }
    if (c === '/' && next === '/') {
      inLineComment = true;
      i++;
      col++;
      continue;
    }
    if (c === '/' && next === '*') {
      inBlockComment = true;
      blockCommentStart = { line, col };
      i++;
      col++;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      quote = c;
      quoteStart = { line, col };
      continue;
    }
    if (c === '{' || c === '(' || c === '[') {
      stack.push({ ch: c, line, col });
    } else if (c === '}' || c === ')' || c === ']') {
      const expected = c === '}' ? '{' : c === ')' ? '(' : '[';
      if (stack.length > 0 && stack[stack.length - 1].ch === expected) {
        stack.pop();
      } else {
        return { line, column: col };
      }
    }
  }
  if (quoteStart) return quoteStart;
  if (blockCommentStart) return blockCommentStart;
  if (stack.length > 0) {
    const top = stack[stack.length - 1];
    return { line: top.line, column: top.col };
  }
  return {};
}

export function validateJsSyntax(
  filePath: string,
  source: string,
  info?: ScannedModuleInfo,
  importedBy?: string,
): void {
  const scan = info ?? scanEsModule(source);
  const checkBody = buildSyntaxValidationSource(source, scan);
  try {
    if (scan.usesTopLevelAwait) {
      new AsyncFunctionCtor(checkBody);
    } else {
      new Function(checkBody);
    }
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const loc = extractSyntaxLocation(err, source);
    throw new WorldModuleError({
      stage: 'parsing',
      filePath,
      line: loc.line,
      column: loc.column,
      importedBy,
      message: rawMsg,
    });
  }
}

export interface ValidationGraphResult {
  ok: true;
  entryFile: string;
  scannedCache: Map<string, ScannedModuleInfo>;
  reachableJsFiles: string[];
  requiredThreeAddons: string[];
}

export function validateWorldWorkspaceGraph(
  workspace: WorldWorkspaceData,
): ValidationGraphResult | { ok: false; error: string } {
  const entryPath = workspace.entryFile;
  if (!entryPath) {
    return { ok: false, error: '[Loading] No entry file selected for this world.' };
  }
  const entry = workspace.entries[entryPath];
  if (!entry || entry.type !== 'file') {
    return {
      ok: false,
      error: `[Loading] "${entryPath}": Entry file was not found in the world workspace.`,
    };
  }
  if (!entry.content || !entry.content.trim()) {
    return { ok: false, error: `[Loading] "${entryPath}": Entry file is empty.` };
  }

  const scannedCache = new Map<string, ScannedModuleInfo>();
  const reachableJsFiles: string[] = [];
  const visited = new Set<string>();
  const requiredAddons = new Set<string>();

  const walk = (filePath: string, importedBy?: string, importLine?: number): void => {
    if (visited.has(filePath)) return;
    visited.add(filePath);

    const item = workspace.entries[filePath];
    if (!item || item.type !== 'file') {
      throw new WorldModuleError({
        stage: 'resolving',
        filePath,
        line: importLine,
        importedBy,
        message: 'File not found in world workspace.',
      });
    }

    if (item.encoding === 'dataUrl') return;
    const ext = getFileExtension(filePath);
    if (ext === '.json') {
      try {
        JSON.parse(item.content ?? '{}');
      } catch (err) {
        throw new WorldModuleError({
          stage: 'parsing',
          filePath,
          importedBy,
          message: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      return;
    }

    if (!isJavaScriptEntryCandidate(filePath)) return;

    const source = item.content ?? '';
    const scan = scanEsModule(source);
    scannedCache.set(filePath, scan);
    validateJsSyntax(filePath, source, scan, importedBy);
    reachableJsFiles.push(filePath);

    for (const imp of scan.staticImports) {
      if (imp.specifier === 'three') continue;
      if (isThreeBareSpecifier(imp.specifier)) {
        requiredAddons.add(imp.specifier);
        continue;
      }
      const target = resolveWorkspaceEntry(
        workspace.entries,
        filePath,
        imp.specifier,
        imp.line,
      );
      walk(target.path, filePath, imp.line);
    }
  };

  try {
    walk(entryPath);
    return {
      ok: true,
      entryFile: entryPath,
      scannedCache,
      reachableJsFiles,
      requiredThreeAddons: Array.from(requiredAddons),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface WorldModuleActivateOptions {
  isAborted?: () => boolean;
  scopedGlobals?: Record<string, unknown>;
}

export interface WorldModuleRunSession {
  runId: string;
  activate: (ctx: NoveraRuntimeContext, options?: WorldModuleActivateOptions) => Promise<void>;
  deactivate: () => Promise<void>;
  dispose: () => void;
}

function buildThreeShimCode(runId: string, THREEObj: Record<string, unknown>): string {
  const safeKeys = Object.keys(THREEObj).filter(
    (k) => k !== 'default' && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k),
  );
  const exportsList = safeKeys
    .map((k) => `export const ${k} = __T[${JSON.stringify(k)}];`)
    .join('\n');
  return `const __T = globalThis[${JSON.stringify(RUN_BRIDGE_GLOBAL_KEY)}][${JSON.stringify(runId)}].ctx.THREE;\nexport default __T;\n${exportsList}\n`;
}

function buildAddonShimCode(
  runId: string,
  spec: string,
  addonObj: Record<string, unknown>,
): string {
  const safeKeys = Object.keys(addonObj).filter(
    (k) => k !== 'default' && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k),
  );
  const lines = safeKeys
    .map((k) => `export const ${k} = __A[${JSON.stringify(k)}];`)
    .join('\n');
  const hasDefault = 'default' in addonObj;
  return (
    `const __A = globalThis[${JSON.stringify(RUN_BRIDGE_GLOBAL_KEY)}][${JSON.stringify(runId)}].addons[${JSON.stringify(spec)}];\n` +
    (hasDefault ? `export default __A.default;\n` : '') +
    lines +
    '\n'
  );
}

function sanitizeErrorMessageUrls(message: string, urlToFile: Map<string, string>): string {
  let out = message;
  for (const [url, filePath] of urlToFile.entries()) {
    if (out.includes(url)) {
      out = out.split(url).join(filePath);
    }
  }
  return out;
}

function extractLocationFromError(
  err: unknown,
  urlToFile: Map<string, string>,
): { filePath?: string; line?: number; column?: number } {
  if (!(err instanceof Error) || !err.stack) return {};
  const lines = err.stack.split('\n');
  for (const stackLine of lines) {
    // Match `novera-world/<encodedFile>:<line>:<col>`
    const noveraMatch = /novera-world\/([^:)\s]+):(\d+):(\d+)/.exec(stackLine);
    if (noveraMatch) {
      return {
        filePath: decodeURI(noveraMatch[1]),
        line: Number(noveraMatch[2]),
        column: Number(noveraMatch[3]),
      };
    }
    // Match blob/data URL mapped in urlToFile
    for (const [url, filePath] of urlToFile.entries()) {
      const idx = stackLine.indexOf(url);
      if (idx !== -1) {
        const after = stackLine.slice(idx + url.length);
        const lc = /^:(\d+):(\d+)/.exec(after);
        return {
          filePath,
          line: lc ? Number(lc[1]) : undefined,
          column: lc ? Number(lc[2]) : undefined,
        };
      }
    }
  }
  return {};
}

export function createWorldModuleSession(
  workspace: WorldWorkspaceData,
  assetUrlMap: Record<string, string>,
  preScanned?: Map<string, ScannedModuleInfo>,
): WorldModuleRunSession {
  const runId = `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const blobUrls: string[] = [];
  const moduleUrlCache = new Map<string, string>();
  const urlToFile = new Map<string, string>();
  const cycleProxyCache = new Map<string, string>();
  const cycleTargets = new Set<string>();
  const dynamicPromiseCache = new Map<string, Promise<Record<string, unknown>>>();
  const scanCache = preScanned ?? new Map<string, ScannedModuleInfo>();
  let entryModuleNamespace: Record<string, unknown> | null = null;
  let disposed = false;

  const store = getRunBridgeStore();

  let activeScopedGlobalKeys: string[] = [];

  const rewriteModuleCode = (
    filePath: string,
    source: string,
    scan: ScannedModuleInfo,
    resolvedSpecUrls: Map<ScannedImportExportSpec, string>,
    isCycleTarget: boolean,
  ): string => {
    const edits: Array<{ start: number; end: number; text: string }> = [];

    for (const imp of scan.staticImports) {
      const targetUrl = resolvedSpecUrls.get(imp);
      if (targetUrl) {
        edits.push({
          start: imp.specStart,
          end: imp.specEnd,
          text: JSON.stringify(targetUrl),
        });
      }
    }

    for (const dyn of scan.dynamicImports) {
      // Preserve exact newlines between `import` and `(`
      const gap = source.slice(dyn.importStart + 6, dyn.parenOpenEnd - 1);
      edits.push({
        start: dyn.importStart,
        end: dyn.parenOpenEnd,
        text: `__noveraImport(${JSON.stringify(filePath)},${gap} `,
      });
    }

    let body = source;
    edits.sort((a, b) => b.start - a.start);
    for (const e of edits) {
      body = body.slice(0, e.start) + e.text + body.slice(e.end);
    }

    // Inject non-colliding runtime bindings on Line 1 with zero extra newlines so line numbers match 1:1
    const bridgeExpr = `globalThis[${JSON.stringify(RUN_BRIDGE_GLOBAL_KEY)}][${JSON.stringify(runId)}]`;
    const preludeParts: string[] = [];
    const injectKeys = RUNTIME_CONTEXT_KEYS.filter((k) => !scan.declaredTopLevelIds.has(k));
    if (injectKeys.length > 0) {
      preludeParts.push(`const { ${injectKeys.join(', ')} } = ${bridgeExpr}.ctx;`);
    }
    const injectGlobals = activeScopedGlobalKeys.filter((k) => !scan.declaredTopLevelIds.has(k));
    if (injectGlobals.length > 0) {
      preludeParts.push(`const { ${injectGlobals.join(', ')} } = ${bridgeExpr}.globals;`);
    }
    if (scan.dynamicImports.length > 0) {
      preludeParts.push(`const __noveraImport = ${bridgeExpr}.importFrom;`);
    }

    let cycleTop = '';
    let cycleBottom = '';
    if (isCycleTarget) {
      const safeNames = Array.from(scan.exportedNames).filter((n) => n !== 'default');
      const entriesStr = safeNames
        .map((n) => `${n}: (() => { try { return ${n}; } catch { return undefined; } })()`)
        .join(', ');
      const syncCall = `${bridgeExpr}.syncCycle(${JSON.stringify(filePath)}, { ${entriesStr} });`;
      cycleTop = syncCall;
      cycleBottom = `\n${syncCall}`;
    }

    const line1Prefix = `${preludeParts.join(' ')}${cycleTop}${preludeParts.length > 0 || cycleTop ? ' ' : ''}`;
    return `${line1Prefix}${body}${cycleBottom}\n//# sourceURL=novera-world/${encodeURI(filePath)}\n`;
  };

  const ensureThreeShimUrl = (THREEObj: Record<string, unknown>): string => {
    const key = '__shim__:three';
    const existing = moduleUrlCache.get(key);
    if (existing) return existing;
    const url = createEsmModuleUrl(buildThreeShimCode(runId, THREEObj), blobUrls);
    moduleUrlCache.set(key, url);
    return url;
  };

  const ensureAddonShimUrl = async (spec: string, bridge: RunBridgeEntry): Promise<string> => {
    const key = `__addon__:${spec}`;
    const existing = moduleUrlCache.get(key);
    if (existing) return existing;
    const mod = await resolveThreeAddonModuleAsync(spec);
    if (!mod) {
      throw new WorldModuleError({
        stage: 'resolving',
        filePath: spec,
        message: `Three.js addon "${spec}" is not available.`,
      });
    }
    bridge.addons[spec] = mod;
    const url = createEsmModuleUrl(buildAddonShimCode(runId, spec, mod), blobUrls);
    moduleUrlCache.set(key, url);
    return url;
  };

  const ensureCycleProxyUrl = (filePath: string, scan: ScannedModuleInfo, bridge: RunBridgeEntry): string => {
    const existing = cycleProxyCache.get(filePath);
    if (existing) return existing;

    cycleTargets.add(filePath);
    if (!bridge.cycles[filePath]) bridge.cycles[filePath] = Object.create(null);

    const names = Array.from(scan.exportedNames).filter(
      (n) => n !== 'default' && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(n),
    );
    const bridgeExpr = `globalThis[${JSON.stringify(RUN_BRIDGE_GLOBAL_KEY)}][${JSON.stringify(runId)}]`;
    const decls = names.map((n) => `export let ${n};`).join('\n');
    const assigns = names
      .map((n) => `if (${JSON.stringify(n)} in snap) ${n} = snap[${JSON.stringify(n)}];`)
      .join(' ');
    const code =
      `${decls}\n` +
      `const __b = ${bridgeExpr};\n` +
      `(__b.cycleUpdaters[${JSON.stringify(filePath)}] ||= []).push(() => {\n` +
      `  const snap = __b.cycles[${JSON.stringify(filePath)}] || {}; ${assigns}\n` +
      `});\n`;

    const proxyUrl = createEsmModuleUrl(code, blobUrls);
    cycleProxyCache.set(filePath, proxyUrl);
    return proxyUrl;
  };

  const linkFileSubgraph = async (
    filePath: string,
    bridge: RunBridgeEntry,
    linkingStack: Set<string>,
    importedBy?: string,
    importLine?: number,
  ): Promise<string> => {
    const cachedUrl = moduleUrlCache.get(filePath);
    if (cachedUrl) return cachedUrl;

    const entry = workspace.entries[filePath];
    if (!entry || entry.type !== 'file') {
      throw new WorldModuleError({
        stage: 'resolving',
        filePath,
        line: importLine,
        importedBy,
        message: 'File not found in world workspace.',
      });
    }

    if (entry.encoding === 'dataUrl') {
      const resolvedAsset = assetUrlMap[filePath] ?? entry.content ?? '';
      bridge.assets[filePath] = resolvedAsset;
      const code = `export default globalThis[${JSON.stringify(RUN_BRIDGE_GLOBAL_KEY)}][${JSON.stringify(runId)}].assets[${JSON.stringify(filePath)}];\n`;
      const url = createEsmModuleUrl(code, blobUrls);
      moduleUrlCache.set(filePath, url);
      urlToFile.set(url, filePath);
      return url;
    }

    const ext = getFileExtension(filePath);
    if (ext === '.json') {
      let parsed: unknown;
      try {
        parsed = JSON.parse(entry.content ?? '{}');
      } catch (err) {
        throw new WorldModuleError({
          stage: 'parsing',
          filePath,
          importedBy,
          message: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      bridge.jsonModules[filePath] = parsed;
      const bridgeExpr = `globalThis[${JSON.stringify(RUN_BRIDGE_GLOBAL_KEY)}][${JSON.stringify(runId)}]`;
      let namedJson = '';
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        namedJson = Object.keys(parsed as Record<string, unknown>)
          .filter((k) => k !== 'default' && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k))
          .map((k) => `export const ${k} = __j[${JSON.stringify(k)}];`)
          .join('\n');
      }
      const code = `const __j = ${bridgeExpr}.jsonModules[${JSON.stringify(filePath)}];\nexport default __j;\n${namedJson}\n`;
      const url = createEsmModuleUrl(code, blobUrls);
      moduleUrlCache.set(filePath, url);
      urlToFile.set(url, filePath);
      return url;
    }

    if (!isJavaScriptEntryCandidate(filePath)) {
      bridge.assets[filePath] = entry.content ?? '';
      const code = `export default globalThis[${JSON.stringify(RUN_BRIDGE_GLOBAL_KEY)}][${JSON.stringify(runId)}].assets[${JSON.stringify(filePath)}];\n`;
      const url = createEsmModuleUrl(code, blobUrls);
      moduleUrlCache.set(filePath, url);
      urlToFile.set(url, filePath);
      return url;
    }

    const source = entry.content ?? '';
    let scan = scanCache.get(filePath);
    if (!scan) {
      scan = scanEsModule(source);
      scanCache.set(filePath, scan);
    }

    if (linkingStack.has(filePath)) {
      return ensureCycleProxyUrl(filePath, scan, bridge);
    }

    linkingStack.add(filePath);
    const resolvedSpecUrls = new Map<ScannedImportExportSpec, string>();

    try {
      for (const imp of scan.staticImports) {
        if (imp.specifier === 'three') {
          resolvedSpecUrls.set(
            imp,
            ensureThreeShimUrl(bridge.ctx.THREE as unknown as Record<string, unknown>),
          );
          continue;
        }
        if (isThreeBareSpecifier(imp.specifier)) {
          const addonUrl = await ensureAddonShimUrl(imp.specifier, bridge);
          resolvedSpecUrls.set(imp, addonUrl);
          continue;
        }
        const target = resolveWorkspaceEntry(
          workspace.entries,
          filePath,
          imp.specifier,
          imp.line,
        );
        const childUrl = await linkFileSubgraph(
          target.path,
          bridge,
          linkingStack,
          filePath,
          imp.line,
        );
        resolvedSpecUrls.set(imp, childUrl);
      }
    } finally {
      linkingStack.delete(filePath);
    }

    const isCycleTarget = cycleTargets.has(filePath);
    const finalCode = rewriteModuleCode(
      filePath,
      source,
      scan,
      resolvedSpecUrls,
      isCycleTarget,
    );
    const url = createEsmModuleUrl(finalCode, blobUrls);
    moduleUrlCache.set(filePath, url);
    urlToFile.set(url, filePath);
    return url;
  };

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    delete store[runId];
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      for (const url of blobUrls) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore
        }
      }
    }
    blobUrls.length = 0;
  };

  return {
    runId,
    activate: async (ctx: NoveraRuntimeContext, options?: WorldModuleActivateOptions) => {
      const entryPath = workspace.entryFile;
      if (!entryPath) {
        throw new WorldModuleError({
          stage: 'loading',
          filePath: '(entry)',
          message: 'No entry file selected for this world.',
        });
      }
      if (disposed || options?.isAborted?.()) {
        cleanup();
        return;
      }

      const providedGlobals = options?.scopedGlobals ?? {};
      activeScopedGlobalKeys = SCOPED_GLOBAL_KEYS.filter(
        (k) => providedGlobals[k] !== undefined,
      );

      const bridge: RunBridgeEntry = {
        ctx,
        globals: providedGlobals,
        addons: Object.create(null),
        jsonModules: Object.create(null),
        assets: Object.create(null),
        cycles: Object.create(null),
        cycleUpdaters: Object.create(null),
        syncCycle: (filePath: string, snapshot: Record<string, unknown>) => {
          bridge.cycles[filePath] = snapshot;
          const list = bridge.cycleUpdaters[filePath];
          if (list) {
            for (const fn of list) fn();
          }
        },
        importFrom: async (fromFile: string, spec: string): Promise<Record<string, unknown>> => {
          if (disposed || options?.isAborted?.()) {
            throw new WorldModuleError({
              stage: 'loading',
              filePath: spec,
              importedBy: fromFile,
              message: 'Execution was stopped while loading dynamic module.',
            });
          }
          if (spec === 'three') {
            return ctx.THREE as unknown as Record<string, unknown>;
          }
          if (isThreeBareSpecifier(spec)) {
            const mod = await resolveThreeAddonModuleAsync(spec);
            if (!mod) {
              throw new WorldModuleError({
                stage: 'resolving',
                filePath: spec,
                importedBy: fromFile,
                message: `Three.js addon "${spec}" is not available.`,
              });
            }
            return mod;
          }

          const target = resolveWorkspaceEntry(workspace.entries, fromFile, spec);
          let cachedPromise = dynamicPromiseCache.get(target.path);
          if (!cachedPromise) {
            cachedPromise = (async () => {
              const targetUrl = await linkFileSubgraph(
                target.path,
                bridge,
                new Set<string>(),
                fromFile,
              );
              if (disposed || options?.isAborted?.()) {
                throw new WorldModuleError({
                  stage: 'loading',
                  filePath: target.path,
                  importedBy: fromFile,
                  message: 'Execution was stopped while loading dynamic module.',
                });
              }
              try {
                return (await import(/* @vite-ignore */ targetUrl)) as Record<string, unknown>;
              } catch (err) {
                if (err instanceof WorldModuleError) throw err;
                const loc = extractLocationFromError(err, urlToFile);
                const rawMsg = err instanceof Error ? err.message : String(err);
                throw new WorldModuleError({
                  stage: err instanceof SyntaxError ? 'parsing' : 'execution',
                  filePath: loc.filePath ?? target.path,
                  line: loc.line,
                  column: loc.column,
                  importedBy: fromFile,
                  message: sanitizeErrorMessageUrls(rawMsg, urlToFile),
                });
              }
            })();
            dynamicPromiseCache.set(target.path, cachedPromise);
          }
          return cachedPromise;
        },
      };

      store[runId] = bridge;

      const entryUrl = await linkFileSubgraph(entryPath, bridge, new Set<string>());
      if (disposed || options?.isAborted?.()) {
        cleanup();
        return;
      }

      const importPromise = (async () => {
        try {
          return (await import(/* @vite-ignore */ entryUrl)) as Record<string, unknown>;
        } catch (err) {
          if (err instanceof WorldModuleError) throw err;
          const loc = extractLocationFromError(err, urlToFile);
          const rawMsg = err instanceof Error ? err.message : String(err);
          throw new WorldModuleError({
            stage: err instanceof SyntaxError ? 'parsing' : 'execution',
            filePath: loc.filePath ?? entryPath,
            line: loc.line,
            column: loc.column,
            message: sanitizeErrorMessageUrls(rawMsg, urlToFile),
          });
        }
      })();
      dynamicPromiseCache.set(entryPath, importPromise);

      const mod = await importPromise;
      if (disposed || options?.isAborted?.()) {
        cleanup();
        return;
      }
      entryModuleNamespace = mod;

      const def = mod.default as
        | ((c: NoveraRuntimeContext) => void | Promise<void>)
        | { activate?: (c: NoveraRuntimeContext) => void | Promise<void> }
        | undefined;

      try {
        if (typeof mod.activate === 'function') {
          await (mod.activate as (c: NoveraRuntimeContext) => void | Promise<void>)(ctx);
        } else if (typeof def === 'function') {
          if (isClassConstructor(def)) {
            const staticActivate = (
              def as unknown as { activate?: (c: NoveraRuntimeContext) => void | Promise<void> }
            ).activate;
            if (typeof staticActivate === 'function') {
              await staticActivate(ctx);
            }
          } else {
            await def(ctx);
          }
        } else if (def && typeof def.activate === 'function') {
          await def.activate(ctx);
        }
      } catch (err) {
        if (options?.isAborted?.()) return;
        if (err instanceof WorldModuleError) throw err;
        const loc = extractLocationFromError(err, urlToFile);
        const rawMsg = err instanceof Error ? err.message : String(err);
        throw new WorldModuleError({
          stage: 'execution',
          filePath: loc.filePath ?? entryPath,
          line: loc.line,
          column: loc.column,
          message: sanitizeErrorMessageUrls(rawMsg, urlToFile),
        });
      }
    },
    deactivate: async () => {
      if (entryModuleNamespace && typeof entryModuleNamespace.deactivate === 'function') {
        await (entryModuleNamespace.deactivate as () => void | Promise<void>)();
      }
    },
    dispose: cleanup,
  };
}
