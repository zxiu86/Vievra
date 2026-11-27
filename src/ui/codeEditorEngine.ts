import type { ExtensionFileKind } from '../extensions/ExtensionTypes';

export interface LineIndex {
  starts: number[];
  ends: number[];
  lineCount: number;
  maxLineChars: number;
}

export interface VirtualWindow {
  startLine: number;
  endLine: number;
  offsetY: number;
}

export interface HighlightToken {
  text: string;
  className: string;
}

const JS_KEYWORDS = new Set([
  'async',
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'default',
  'delete',
  'else',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'from',
  'function',
  'if',
  'import',
  'in',
  'instanceof',
  'let',
  'new',
  'null',
  'of',
  'return',
  'static',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'undefined',
  'var',
  'void',
  'while',
  'yield',
]);

const RUNTIME_GLOBALS = new Set([
  'THREE',
  'scene',
  'camera',
  'renderer',
  'controls',
  'files',
  'onUpdate',
  'onDispose',
  'Math',
  'console',
  'Promise',
  'Array',
  'Object',
  'Map',
  'Set',
  'Float32Array',
  'Uint16Array',
  'Uint32Array',
]);

/**
 * Fast O(N) single-pass line index using `indexOf('\n')` with zero per-line string allocations.
 */
export function indexDocumentLines(text: string): LineIndex {
  const starts: number[] = [];
  const ends: number[] = [];
  let maxLineChars = 0;
  let pos = 0;
  const len = text.length;

  while (pos <= len) {
    const nl = text.indexOf('\n', pos);
    const end = nl === -1 ? len : nl;
    const trimmedEnd = end > pos && text.charCodeAt(end - 1) === 13 ? end - 1 : end;
    starts.push(pos);
    ends.push(trimmedEnd);
    const lineLen = trimmedEnd - pos;
    if (lineLen > maxLineChars) {
      maxLineChars = lineLen;
    }
    if (nl === -1) break;
    pos = nl + 1;
  }

  return {
    starts,
    ends,
    lineCount: starts.length,
    maxLineChars,
  };
}

export function getLineSlice(text: string, index: LineIndex, lineIdx: number): string {
  if (lineIdx < 0 || lineIdx >= index.lineCount) return '';
  return text.slice(index.starts[lineIdx], index.ends[lineIdx]);
}

export function getCursorLineCol(
  index: LineIndex,
  offset: number,
): { line: number; col: number } {
  const { starts, lineCount } = index;
  if (lineCount === 0) return { line: 1, col: 1 };

  let lo = 0;
  let hi = lineCount - 1;
  let found = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (starts[mid] <= offset) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return {
    line: found + 1,
    col: Math.max(1, offset - starts[found] + 1),
  };
}

export function computeVirtualWindow(
  lineCount: number,
  scrollTop: number,
  viewportHeight: number,
  lineHeight: number,
  overscan = 14,
): VirtualWindow {
  if (lineCount <= 0 || lineHeight <= 0) {
    return { startLine: 0, endLine: 0, offsetY: 0 };
  }
  const safeTop = Math.max(0, scrollTop);
  const safeHeight = Math.max(lineHeight, viewportHeight);
  const rawStart = Math.floor(safeTop / lineHeight);
  const visibleCount = Math.ceil(safeHeight / lineHeight) + 1;

  const startLine = Math.max(0, rawStart - overscan);
  const endLine = Math.min(lineCount, rawStart + visibleCount + overscan);

  return {
    startLine,
    endLine,
    offsetY: startLine * lineHeight,
  };
}

const MAX_TOKEN_CACHE = 3000;
const MAX_HIGHLIGHT_LINE_CHARS = 1800;
const tokenCache = new Map<string, HighlightToken[]>();

const TOKEN_PATTERN =
  /(\/\/.*$|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|\b0x[0-9a-fA-F]+\b|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][\w$]*\b)/g;

/**
 * Tokenizes a single line using ONLY color classes (never bold/italic) so glyph
 * advance widths and line heights remain 100% identical to the underlying textarea.
 */
export function tokenizeCodeLine(line: string, kind: ExtensionFileKind): HighlightToken[] {
  if (line.length === 0) {
    return [];
  }
  if (kind === 'text' || line.length > MAX_HIGHLIGHT_LINE_CHARS) {
    return [{ text: line, className: 'text-neutral-200' }];
  }

  const cacheKey = `${kind}:${line}`;
  const cached = tokenCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const tokens: HighlightToken[] = [];
  TOKEN_PATTERN.lastIndex = 0;
  let lastIndex = 0;
  let m: RegExpExecArray | null;

  while ((m = TOKEN_PATTERN.exec(line)) !== null) {
    if (m.index > lastIndex) {
      tokens.push({ text: line.slice(lastIndex, m.index), className: 'text-neutral-400' });
    }
    const word = m[0];
    if (word.startsWith('//') || word.startsWith('/*')) {
      tokens.push({ text: word, className: 'text-neutral-500' });
    } else if (word.startsWith("'") || word.startsWith('"') || word.startsWith('`')) {
      tokens.push({
        text: word,
        className: kind === 'json' ? 'text-sky-300' : 'text-emerald-300',
      });
    } else if (/^(0x|\d)/.test(word)) {
      tokens.push({ text: word, className: 'text-amber-300' });
    } else if (JS_KEYWORDS.has(word)) {
      tokens.push({ text: word, className: 'text-violet-400' });
    } else if (RUNTIME_GLOBALS.has(word)) {
      tokens.push({ text: word, className: 'text-sky-400' });
    } else {
      tokens.push({ text: word, className: 'text-neutral-100' });
    }
    lastIndex = TOKEN_PATTERN.lastIndex;
  }

  if (lastIndex < line.length) {
    tokens.push({ text: line.slice(lastIndex), className: 'text-neutral-400' });
  }

  if (tokenCache.size >= MAX_TOKEN_CACHE) {
    // Evict oldest chunk to keep memory bounded
    let removed = 0;
    for (const k of tokenCache.keys()) {
      tokenCache.delete(k);
      if (++removed >= 500) break;
    }
  }
  tokenCache.set(cacheKey, tokens);

  return tokens;
}
