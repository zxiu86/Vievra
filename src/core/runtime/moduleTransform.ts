export interface ScannedImportBinding {
  imported: string;
  local: string;
}

export interface ScannedReexportPair {
  imported: string;
  exported: string;
}

export interface ScannedImportExportSpec {
  kind: 'import' | 'reexport';
  specifier: string;
  specStart: number;
  specEnd: number;
  statementStart: number;
  statementEnd: number;
  line: number;
  column: number;
  localBindings: string[];
  reexportedNames: string[];
  hasStarReexport: boolean;
  defaultBinding?: string;
  namespaceBinding?: string;
  namedBindings: ScannedImportBinding[];
  namespaceExport?: string;
  reexportPairs: ScannedReexportPair[];
}

export interface ScannedDynamicImport {
  importStart: number;
  parenOpenEnd: number;
  line: number;
  column: number;
}

export interface ScannedExportStripSpan {
  start: number;
  end: number;
  replacement: string;
  cjsReplacement: string;
}

export interface ScannedModuleInfo {
  staticImports: ScannedImportExportSpec[];
  dynamicImports: ScannedDynamicImport[];
  importMetaSpans: Array<{ start: number; end: number }>;
  exportStripSpans: ScannedExportStripSpan[];
  localExportPairs: Array<{ local: string; exported: string }>;
  namedDefaultExport: string | null;
  declaredTopLevelIds: Set<string>;
  exportedNames: Set<string>;
  hasDefaultExport: boolean;
  usesTopLevelAwait: boolean;
}

export function isClassConstructor(value: unknown): boolean {
  if (typeof value !== 'function') return false;
  return /^\s*class(?:\s|\{|$)/.test(Function.prototype.toString.call(value));
}

export function resolveRelativeModulePath(fromFile: string, spec: string): string {
  const cleanSpec = spec.replace(/\\/g, '/').replace(/^\.\//, '');
  if (cleanSpec.startsWith('/')) {
    return cleanSpec.replace(/^\/+/, '');
  }
  const dirParts = fromFile.split('/').slice(0, -1);
  for (const part of cleanSpec.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') dirParts.pop();
    else dirParts.push(part);
  }
  return dirParts.join('/');
}

export function resolveWorkspaceModulePathSafe(
  fromFile: string,
  spec: string,
): { ok: true; path: string } | { ok: false; reason: string } {
  const cleanSpec = spec.replace(/\\/g, '/');
  if (cleanSpec.startsWith('/')) {
    const trimmed = cleanSpec.replace(/^\/+/, '');
    return trimmed
      ? { ok: true, path: trimmed }
      : { ok: false, reason: `Invalid empty module path "${spec}".` };
  }

  const dirParts = fromFile.split('/').slice(0, -1);
  for (const part of cleanSpec.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (dirParts.length === 0) {
        return {
          ok: false,
          reason: `Path "${spec}" escapes above the world workspace root.`,
        };
      }
      dirParts.pop();
    } else {
      dirParts.push(part);
    }
  }
  const joined = dirParts.join('/');
  if (!joined) {
    return { ok: false, reason: `Module specifier "${spec}" resolves to an empty path.` };
  }
  return { ok: true, path: joined };
}

interface Token {
  type: 'id' | 'str' | 'num' | 'punc' | 'tpl_head' | 'tpl_full';
  value: string;
  start: number;
  end: number;
  line: number;
  col: number;
}

const REGEX_PREV_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'delete',
  'void',
  'typeof',
  'await',
  'yield',
  'else',
  'do',
  'in',
  'instanceof',
  'new',
  'export',
  'default',
  'of',
]);

function isJsWhitespace(ch: number): boolean {
  return (
    ch === 32 ||
    ch === 9 ||
    ch === 11 ||
    ch === 12 ||
    ch === 13 ||
    ch === 0x00a0 ||
    ch === 0xfeff ||
    ch === 0x1680 ||
    (ch >= 0x2000 && ch <= 0x200a) ||
    ch === 0x202f ||
    ch === 0x205f ||
    ch === 0x3000
  );
}

function isJsLineTerminator(ch: number): boolean {
  return ch === 10 || ch === 0x2028 || ch === 0x2029;
}

function isIdentStart(ch: number): boolean {
  if (isJsWhitespace(ch) || isJsLineTerminator(ch) || ch === 0x200b) return false;
  return (
    (ch >= 65 && ch <= 90) ||
    (ch >= 97 && ch <= 122) ||
    ch === 95 ||
    ch === 36 ||
    ch >= 128
  );
}

function isIdentPart(ch: number): boolean {
  if (ch === 0x200c || ch === 0x200d) return true;
  return isIdentStart(ch) || (ch >= 48 && ch <= 57);
}

function applyTemplateBraceDepth(t: Token, braceDepth: number): number {
  if (t.type !== 'tpl_head' && t.type !== 'tpl_full') return braceDepth;
  let next = braceDepth;
  if (t.value.startsWith('}') && next > 0) {
    next--;
  }
  if (t.type === 'tpl_head') {
    next++;
  }
  return next;
}

function decodeJsStringLiteral(raw: string): string {
  if (raw.length < 2) return raw;
  const quote = raw[0];
  const inner = raw.slice(1, -1);
  if (!inner.includes('\\')) return inner;
  try {
    if (quote === '"') {
      return JSON.parse(raw) as string;
    }
    return inner.replace(/\\(.)/g, (_m, ch: string) => {
      switch (ch) {
        case 'n':
          return '\n';
        case 'r':
          return '\r';
        case 't':
          return '\t';
        case '\\':
          return '\\';
        case "'":
          return "'";
        case '"':
          return '"';
        default:
          return ch;
      }
    });
  } catch {
    return inner;
  }
}

/**
 * Comment-, string-, template-literal-, and regex-aware JS token scanner.
 */
function tokenizeJs(source: string): Token[] {
  const tokens: Token[] = [];
  const len = source.length;
  let i = 0;
  let line = 1;
  let lineStart = 0;
  const templateBraceDepths: number[] = [];
  const parenKeywordStack: Array<string | null> = [];
  let lastClosedParenKeyword: string | null = null;
  let braceDepth = 0;

  const canStartRegex = (): boolean => {
    const prev = tokens[tokens.length - 1];
    if (!prev) return true;
    if (prev.type === 'punc') {
      if (prev.value === ')') {
        return (
          lastClosedParenKeyword === 'if' ||
          lastClosedParenKeyword === 'while' ||
          lastClosedParenKeyword === 'for' ||
          lastClosedParenKeyword === 'with'
        );
      }
      return (
        prev.value !== ']' &&
        prev.value !== '}' &&
        prev.value !== '++' &&
        prev.value !== '--'
      );
    }
    if (prev.type === 'id') {
      return REGEX_PREV_KEYWORDS.has(prev.value);
    }
    return false;
  };

  while (i < len) {
    const ch = source.charCodeAt(i);

    // Whitespace & newlines (including NBSP/BOM/Unicode spaces from mobile copy-paste)
    if (isJsWhitespace(ch)) {
      i++;
      continue;
    }
    if (isJsLineTerminator(ch)) {
      line++;
      i++;
      lineStart = i;
      continue;
    }

    // Comments
    if (ch === 47 /* / */) {
      const next = source.charCodeAt(i + 1);
      if (next === 47 /* // */) {
        i += 2;
        while (i < len && source.charCodeAt(i) !== 10) i++;
        continue;
      }
      if (next === 42 /* /* */) {
        i += 2;
        while (i < len) {
          if (source.charCodeAt(i) === 10) {
            line++;
            lineStart = i + 1;
          } else if (source.charCodeAt(i) === 42 && source.charCodeAt(i + 1) === 47) {
            i += 2;
            break;
          }
          i++;
        }
        continue;
      }
      if (canStartRegex()) {
        const start = i;
        const tokLine = line;
        const tokCol = i - lineStart + 1;
        i++;
        let inClass = false;
        while (i < len) {
          const c = source.charCodeAt(i);
          if (c === 92 /* \ */) {
            i += 2;
            continue;
          }
          if (c === 91 /* [ */) inClass = true;
          else if (c === 93 /* ] */) inClass = false;
          else if (c === 47 /* / */ && !inClass) {
            i++;
            break;
          } else if (c === 10) {
            break;
          }
          i++;
        }
        while (i < len && isIdentPart(source.charCodeAt(i))) i++;
        tokens.push({
          type: 'punc',
          value: source.slice(start, i),
          start,
          end: i,
          line: tokLine,
          col: tokCol,
        });
        lastClosedParenKeyword = null;
        continue;
      }
    }

    // Single / Double Quoted String
    if (ch === 39 /* ' */ || ch === 34 /* " */) {
      const start = i;
      const tokLine = line;
      const tokCol = i - lineStart + 1;
      const quote = ch;
      i++;
      while (i < len) {
        const c = source.charCodeAt(i);
        if (c === 92 /* \ */) {
          if (source.charCodeAt(i + 1) === 10) {
            line++;
            lineStart = i + 2;
          }
          i += 2;
          continue;
        }
        if (c === quote) {
          i++;
          break;
        }
        if (c === 10) {
          line++;
          lineStart = i + 1;
        }
        i++;
      }
      tokens.push({
        type: 'str',
        value: source.slice(start, i),
        start,
        end: i,
        line: tokLine,
        col: tokCol,
      });
      continue;
    }

    // Template literal or continuation after `}`
    const resumeTemplate =
      ch === 125 /* } */ &&
      templateBraceDepths.length > 0 &&
      templateBraceDepths[templateBraceDepths.length - 1] === braceDepth;

    if (ch === 96 /* ` */ || resumeTemplate) {
      if (resumeTemplate) {
        templateBraceDepths.pop();
        braceDepth--;
      }
      const start = i;
      const tokLine = line;
      const tokCol = i - lineStart + 1;
      i++;
      let hasExpr = false;
      while (i < len) {
        const c = source.charCodeAt(i);
        if (c === 92 /* \ */) {
          if (source.charCodeAt(i + 1) === 10) {
            line++;
            lineStart = i + 2;
          }
          i += 2;
          continue;
        }
        if (c === 36 /* $ */ && source.charCodeAt(i + 1) === 123 /* { */) {
          hasExpr = true;
          i += 2;
          braceDepth++;
          templateBraceDepths.push(braceDepth);
          break;
        }
        if (c === 96 /* ` */) {
          i++;
          break;
        }
        if (c === 10) {
          line++;
          lineStart = i + 1;
        }
        i++;
      }
      tokens.push({
        type: hasExpr ? 'tpl_head' : 'tpl_full',
        value: source.slice(start, i),
        start,
        end: i,
        line: tokLine,
        col: tokCol,
      });
      continue;
    }

    // Identifier / Keyword
    if (isIdentStart(ch)) {
      const start = i;
      const tokLine = line;
      const tokCol = i - lineStart + 1;
      i++;
      while (i < len && isIdentPart(source.charCodeAt(i))) i++;
      tokens.push({
        type: 'id',
        value: source.slice(start, i),
        start,
        end: i,
        line: tokLine,
        col: tokCol,
      });
      continue;
    }

    // Number literal
    if (
      (ch >= 48 && ch <= 57) ||
      (ch === 46 && source.charCodeAt(i + 1) >= 48 && source.charCodeAt(i + 1) <= 57)
    ) {
      const start = i;
      const tokLine = line;
      const tokCol = i - lineStart + 1;
      i++;
      while (i < len) {
        const c = source.charCodeAt(i);
        if (isIdentPart(c) || c === 46) {
          i++;
        } else if (
          (c === 43 || c === 45) &&
          (source.charCodeAt(i - 1) === 101 || source.charCodeAt(i - 1) === 69)
        ) {
          i++;
        } else {
          break;
        }
      }
      tokens.push({
        type: 'num',
        value: source.slice(start, i),
        start,
        end: i,
        line: tokLine,
        col: tokCol,
      });
      continue;
    }

    // Punctuation
    const start = i;
    const tokLine = line;
    const tokCol = i - lineStart + 1;
    if (ch === 40 /* ( */) {
      const prevTok = tokens[tokens.length - 1];
      const beforePrev = tokens[tokens.length - 2];
      const isMethodName = beforePrev?.type === 'punc' && beforePrev.value === '.';
      parenKeywordStack.push(!isMethodName && prevTok?.type === 'id' ? prevTok.value : null);
      lastClosedParenKeyword = null;
    } else if (ch === 41 /* ) */) {
      lastClosedParenKeyword = parenKeywordStack.length > 0 ? (parenKeywordStack.pop() ?? null) : null;
    } else {
      lastClosedParenKeyword = null;
    }
    if (ch === 123 /* { */) braceDepth++;
    else if (ch === 125 /* } */ && braceDepth > 0) braceDepth--;

    let pLen = 1;
    if (source.slice(i, i + 3) === '...') {
      pLen = 3;
    } else {
      const two = source.slice(i, i + 2);
      if (two === '++' || two === '--' || two === '=>') {
        pLen = 2;
      }
    }
    i += pLen;
    tokens.push({
      type: 'punc',
      value: source.slice(start, i),
      start,
      end: i,
      line: tokLine,
      col: tokCol,
    });
  }

  return tokens;
}

const STATEMENT_START_KEYWORDS = new Set([
  'import',
  'export',
  'const',
  'let',
  'var',
  'function',
  'class',
  'return',
  'throw',
  'if',
  'for',
  'while',
  'do',
  'switch',
  'try',
]);

/**
 * Parses a JS BindingPattern starting at `startIdx`, skipping any default-value
 * initializers cleanly so expressions inside `{ a = fallback }` or `[x = expr]`
 * are never confused with declared identifiers.
 */
function parseBindingPattern(
  tokens: Token[],
  startIdx: number,
  outIds: Set<string>,
): number {
  let idx = startIdx;
  if (idx >= tokens.length) return idx;

  const first = tokens[idx];
  if (first.type === 'id') {
    outIds.add(first.value);
    return idx + 1;
  }

  if (first.type === 'punc' && first.value === '[') {
    idx++;
    while (idx < tokens.length) {
      const t = tokens[idx];
      if (t.type === 'punc' && t.value === ']') {
        return idx + 1;
      }
      if (t.type === 'punc' && t.value === ',') {
        idx++;
        continue;
      }
      if (t.type === 'punc' && t.value === '...') {
        idx++;
        idx = parseBindingPattern(tokens, idx, outIds);
        continue;
      }
      idx = parseBindingPattern(tokens, idx, outIds);
      // Optional default `= <expr>` before `,` or `]`
      if (tokens[idx]?.type === 'punc' && tokens[idx].value === '=') {
        idx++;
        idx = skipBalancedUntil(tokens, idx, ',', ']');
      }
    }
    return idx;
  }

  if (first.type === 'punc' && first.value === '{') {
    idx++;
    while (idx < tokens.length) {
      const t = tokens[idx];
      if (t.type === 'punc' && t.value === '}') {
        return idx + 1;
      }
      if (t.type === 'punc' && t.value === ',') {
        idx++;
        continue;
      }
      if (t.type === 'punc' && t.value === '...') {
        idx++;
        idx = parseBindingPattern(tokens, idx, outIds);
        continue;
      }
      // Computed property `{ [keyExpr]: subPattern }`
      if (t.type === 'punc' && t.value === '[') {
        idx = skipBalancedAfterOpen(tokens, idx + 1, '[', ']');
        if (tokens[idx]?.type === 'punc' && tokens[idx].value === ':') {
          idx = parseBindingPattern(tokens, idx + 1, outIds);
        }
      } else if (t.type === 'id' || t.type === 'str' || t.type === 'num') {
        if (tokens[idx + 1]?.type === 'punc' && tokens[idx + 1].value === ':') {
          idx = parseBindingPattern(tokens, idx + 2, outIds);
        } else if (t.type === 'id') {
          outIds.add(t.value);
          idx++;
        } else {
          idx++;
        }
      } else {
        idx++;
      }

      if (tokens[idx]?.type === 'punc' && tokens[idx].value === '=') {
        idx++;
        idx = skipBalancedUntil(tokens, idx, ',', '}');
      }
    }
    return idx;
  }

  return idx + 1;
}

function skipBalancedAfterOpen(
  tokens: Token[],
  startIdx: number,
  _open: string,
  close: string,
): number {
  let idx = startIdx;
  let paren = 0;
  let brace = 0;
  let bracket = 1;
  while (idx < tokens.length) {
    const t = tokens[idx];
    if (t.type === 'tpl_head' || t.type === 'tpl_full') {
      brace = applyTemplateBraceDepth(t, brace);
      idx++;
      continue;
    }
    if (t.type === 'punc') {
      if (t.value === '(') paren++;
      else if (t.value === ')' && paren > 0) paren--;
      else if (t.value === '{') brace++;
      else if (t.value === '}' && brace > 0) brace--;
      else if (t.value === '[') bracket++;
      else if (t.value === ']') {
        bracket--;
        if (close === ']' && bracket <= 0 && paren === 0 && brace === 0) {
          return idx + 1;
        }
      }
    }
    idx++;
  }
  return idx;
}

function skipBalancedUntil(
  tokens: Token[],
  startIdx: number,
  stopA: string,
  stopB: string,
): number {
  let idx = startIdx;
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  while (idx < tokens.length) {
    const t = tokens[idx];
    if (t.type === 'tpl_head' || t.type === 'tpl_full') {
      brace = applyTemplateBraceDepth(t, brace);
      idx++;
      continue;
    }
    if (t.type === 'punc') {
      if (paren === 0 && brace === 0 && bracket === 0 && (t.value === stopA || t.value === stopB)) {
        return idx;
      }
      if (t.value === '(') paren++;
      else if (t.value === ')' && paren > 0) paren--;
      else if (t.value === '{') brace++;
      else if (t.value === '}' && brace > 0) brace--;
      else if (t.value === '[') bracket++;
      else if (t.value === ']' && bracket > 0) bracket--;
    }
    idx++;
  }
  return idx;
}

/**
 * Collects all identifiers bound in a `const`/`let`/`var` declaration list
 * (e.g. `const a = 1, { b: c = fallback } = obj, [d] = arr;`).
 */
function collectDeclarationListBindings(
  tokens: Token[],
  startIdx: number,
  outIds: Set<string>,
): void {
  let idx = startIdx;
  while (idx < tokens.length) {
    idx = parseBindingPattern(tokens, idx, outIds);
    // Skip `= initializer` if present
    if (tokens[idx]?.type === 'punc' && tokens[idx].value === '=') {
      idx++;
      let paren = 0;
      let brace = 0;
      let bracket = 0;
      while (idx < tokens.length) {
        const t = tokens[idx];
        const prev = tokens[idx - 1];
        if (
          paren === 0 &&
          brace === 0 &&
          bracket === 0 &&
          ((t.type === 'punc' && (t.value === ',' || t.value === ';')) ||
            (prev &&
              t.line > prev.line &&
              t.type === 'id' &&
              STATEMENT_START_KEYWORDS.has(t.value) &&
              !(prev.type === 'punc' && (prev.value === '=' || prev.value === ',' || prev.value === '.'))))
        ) {
          break;
        }
        if (t.type === 'tpl_head' || t.type === 'tpl_full') {
          brace = applyTemplateBraceDepth(t, brace);
        } else if (t.type === 'punc') {
          if (t.value === '(') paren++;
          else if (t.value === ')' && paren > 0) paren--;
          else if (t.value === '{') brace++;
          else if (t.value === '}' && brace > 0) brace--;
          else if (t.value === '[') bracket++;
          else if (t.value === ']' && bracket > 0) bracket--;
        }
        idx++;
      }
    }
    if (tokens[idx]?.type === 'punc' && tokens[idx].value === ',') {
      idx++;
      continue;
    }
    break;
  }
}

export function scanEsModule(source: string): ScannedModuleInfo {
  const tokens = tokenizeJs(source);
  const staticImports: ScannedImportExportSpec[] = [];
  const dynamicImports: ScannedDynamicImport[] = [];
  const importMetaSpans: Array<{ start: number; end: number }> = [];
  const exportStripSpans: ScannedExportStripSpan[] = [];
  const localExportPairs: Array<{ local: string; exported: string }> = [];
  const declaredTopLevelIds = new Set<string>();
  const exportedNames = new Set<string>();
  let namedDefaultExport: string | null = null;
  let hasDefaultExport = false;
  let usesTopLevelAwait = false;

  let parenDepth = 0;
  let braceDepth = 0;
  let bracketDepth = 0;

  const updateDepths = (t: Token) => {
    if (t.type === 'tpl_head' || t.type === 'tpl_full') {
      braceDepth = applyTemplateBraceDepth(t, braceDepth);
      return;
    }
    if (t.type !== 'punc') return;
    if (t.value === '(') parenDepth++;
    else if (t.value === ')' && parenDepth > 0) parenDepth--;
    else if (t.value === '{') braceDepth++;
    else if (t.value === '}' && braceDepth > 0) braceDepth--;
    else if (t.value === '[') bracketDepth++;
    else if (t.value === ']' && bracketDepth > 0) bracketDepth--;
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const prev = tokens[i - 1];
    const atTopLevel = parenDepth === 0 && braceDepth === 0 && bracketDepth === 0;
    const isPropertyName = prev?.type === 'punc' && prev.value === '.';

    if (!isPropertyName && tok.type === 'id' && tok.value === 'await' && braceDepth === 0) {
      usesTopLevelAwait = true;
    }

    // `import.meta` at any depth
    if (
      !isPropertyName &&
      tok.type === 'id' &&
      tok.value === 'import' &&
      tokens[i + 1]?.type === 'punc' &&
      tokens[i + 1].value === '.' &&
      tokens[i + 2]?.type === 'id' &&
      tokens[i + 2].value === 'meta'
    ) {
      importMetaSpans.push({
        start: tok.start,
        end: tokens[i + 2].end,
      });
    }

    // Dynamic `import(...)` at any depth (never `import.meta` or `obj.import(`)
    if (!isPropertyName && tok.type === 'id' && tok.value === 'import') {
      const next = tokens[i + 1];
      if (next?.type === 'punc' && next.value === '(') {
        dynamicImports.push({
          importStart: tok.start,
          parenOpenEnd: next.end,
          line: tok.line,
          column: tok.col,
        });
        updateDepths(tok);
        continue;
      }
    }

    if (!atTopLevel || isPropertyName || tok.type !== 'id') {
      updateDepths(tok);
      continue;
    }

    // Top-level static `import ...`
    if (tok.value === 'import') {
      const next = tokens[i + 1];
      if (next?.type === 'punc' && next.value === '.') {
        updateDepths(tok);
        continue;
      }

      const localBindings: string[] = [];
      let defaultBinding: string | undefined;
      let namespaceBinding: string | undefined;
      const namedBindings: ScannedImportBinding[] = [];
      let j = i + 1;

      // Side-effect: `import './light.js'`
      if (tokens[j]?.type === 'str') {
        const strTok = tokens[j];
        let endIdx = j;
        if (tokens[j + 1]?.type === 'punc' && tokens[j + 1].value === ';') {
          endIdx = j + 1;
        }
        staticImports.push({
          kind: 'import',
          specifier: decodeJsStringLiteral(strTok.value),
          specStart: strTok.start,
          specEnd: strTok.end,
          statementStart: tok.start,
          statementEnd: tokens[endIdx].end,
          line: tok.line,
          column: tok.col,
          localBindings,
          reexportedNames: [],
          hasStarReexport: false,
          namedBindings,
          reexportPairs: [],
        });
        i = endIdx;
        continue;
      }

      // Parse import clause until `from '<spec>'`
      let inBraces = false;
      let specTok: Token | null = null;
      while (j < tokens.length) {
        const t = tokens[j];
        if (!inBraces && t.type === 'id' && t.value === 'from' && tokens[j + 1]?.type === 'str') {
          specTok = tokens[j + 1];
          j += 1;
          break;
        }
        if (t.type === 'punc' && t.value === '{') {
          inBraces = true;
          j++;
          continue;
        }
        if (t.type === 'punc' && t.value === '}') {
          inBraces = false;
          j++;
          continue;
        }
        if (!inBraces && t.type === 'punc' && t.value === '*') {
          if (tokens[j + 1]?.type === 'id' && tokens[j + 1].value === 'as' && tokens[j + 2]?.type === 'id') {
            namespaceBinding = tokens[j + 2].value;
            localBindings.push(namespaceBinding);
            declaredTopLevelIds.add(namespaceBinding);
            j += 3;
            continue;
          }
        }
        if (t.type === 'id' && !inBraces) {
          defaultBinding = t.value;
          localBindings.push(defaultBinding);
          declaredTopLevelIds.add(defaultBinding);
          j++;
          continue;
        }
        if (t.type === 'id' && inBraces) {
          if (tokens[j + 1]?.type === 'id' && tokens[j + 1].value === 'as' && tokens[j + 2]?.type === 'id') {
            const localName = tokens[j + 2].value;
            namedBindings.push({ imported: t.value, local: localName });
            localBindings.push(localName);
            declaredTopLevelIds.add(localName);
            j += 3;
            continue;
          }
          namedBindings.push({ imported: t.value, local: t.value });
          localBindings.push(t.value);
          declaredTopLevelIds.add(t.value);
          j++;
          continue;
        }
        j++;
      }

      if (specTok) {
        let endIdx = j;
        if (tokens[j + 1]?.type === 'punc' && tokens[j + 1].value === ';') {
          endIdx = j + 1;
        }
        staticImports.push({
          kind: 'import',
          specifier: decodeJsStringLiteral(specTok.value),
          specStart: specTok.start,
          specEnd: specTok.end,
          statementStart: tok.start,
          statementEnd: tokens[endIdx].end,
          line: tok.line,
          column: tok.col,
          localBindings,
          reexportedNames: [],
          hasStarReexport: false,
          defaultBinding,
          namespaceBinding,
          namedBindings,
          reexportPairs: [],
        });
        i = endIdx;
        continue;
      }
    }

    // Top-level `export ...`
    if (tok.value === 'export') {
      const next = tokens[i + 1];
      if (!next) {
        updateDepths(tok);
        continue;
      }

      if (next.type === 'id' && next.value === 'default') {
        hasDefaultExport = true;
        const afterDefault = tokens[i + 2];
        let namedDeclId: string | null = null;
        if (afterDefault?.type === 'id' && afterDefault.value === 'function') {
          let nameIdx = i + 3;
          if (tokens[nameIdx]?.type === 'punc' && tokens[nameIdx].value === '*') nameIdx++;
          if (tokens[nameIdx]?.type === 'id') {
            namedDeclId = tokens[nameIdx].value;
            declaredTopLevelIds.add(namedDeclId);
          }
        } else if (afterDefault?.type === 'id' && afterDefault.value === 'class') {
          if (tokens[i + 3]?.type === 'id') {
            namedDeclId = tokens[i + 3].value;
            declaredTopLevelIds.add(namedDeclId);
          }
        } else if (
          afterDefault?.type === 'id' &&
          afterDefault.value === 'async' &&
          tokens[i + 3]?.type === 'id' &&
          tokens[i + 3].value === 'function'
        ) {
          let nameIdx = i + 4;
          if (tokens[nameIdx]?.type === 'punc' && tokens[nameIdx].value === '*') nameIdx++;
          if (tokens[nameIdx]?.type === 'id') {
            namedDeclId = tokens[nameIdx].value;
            declaredTopLevelIds.add(namedDeclId);
          }
        }

        if (namedDeclId) {
          namedDefaultExport = namedDeclId;
          const defaultGap = source.slice(tok.start, afterDefault.start);
          const pad = '\n'.repeat((defaultGap.match(/\n/g) || []).length);
          exportStripSpans.push({
            start: tok.start,
            end: afterDefault.start,
            replacement: pad,
            cjsReplacement: pad,
          });
        } else {
          const defaultGap = source.slice(tok.start, next.end);
          const pad = '\n'.repeat((defaultGap.match(/\n/g) || []).length);
          exportStripSpans.push({
            start: tok.start,
            end: next.end,
            replacement: 'const __defaultExport =' + pad,
            cjsReplacement: 'const __defaultExport =' + pad,
          });
        }
        updateDepths(tok);
        continue;
      }

      if (
        next.type === 'id' &&
        (next.value === 'function' || next.value === 'class' || next.value === 'const' || next.value === 'let' || next.value === 'var')
      ) {
        const gap = source.slice(tok.start, next.start);
        const pad = '\n'.repeat((gap.match(/\n/g) || []).length);
        exportStripSpans.push({
          start: tok.start,
          end: next.start,
          replacement: pad,
          cjsReplacement: pad,
        });
        if (next.value === 'function' || next.value === 'class') {
          let nameIdx = i + 2;
          if (next.value === 'function' && tokens[nameIdx]?.type === 'punc' && tokens[nameIdx].value === '*') {
            nameIdx++;
          }
          if (tokens[nameIdx]?.type === 'id') {
            declaredTopLevelIds.add(tokens[nameIdx].value);
            exportedNames.add(tokens[nameIdx].value);
          }
        } else {
          const declIds = new Set<string>();
          collectDeclarationListBindings(tokens, i + 2, declIds);
          for (const id of declIds) {
            declaredTopLevelIds.add(id);
            exportedNames.add(id);
          }
        }
        updateDepths(tok);
        continue;
      }

      if (
        next.type === 'id' &&
        next.value === 'async' &&
        tokens[i + 2]?.type === 'id' &&
        tokens[i + 2].value === 'function'
      ) {
        const gap = source.slice(tok.start, next.start);
        const pad = '\n'.repeat((gap.match(/\n/g) || []).length);
        exportStripSpans.push({
          start: tok.start,
          end: next.start,
          replacement: pad,
          cjsReplacement: pad,
        });
        let nameIdx = i + 3;
        if (tokens[nameIdx]?.type === 'punc' && tokens[nameIdx].value === '*') nameIdx++;
        if (tokens[nameIdx]?.type === 'id') {
          declaredTopLevelIds.add(tokens[nameIdx].value);
          exportedNames.add(tokens[nameIdx].value);
        }
        updateDepths(tok);
        continue;
      }

      // `export * from '...'` or `export * as ns from '...'`
      if (next.type === 'punc' && next.value === '*') {
        let j = i + 2;
        let nsExport: string | undefined;
        if (tokens[j]?.type === 'id' && tokens[j].value === 'as' && tokens[j + 1]?.type === 'id') {
          nsExport = tokens[j + 1].value;
          exportedNames.add(nsExport);
          j += 2;
        }
        if (tokens[j]?.type === 'id' && tokens[j].value === 'from' && tokens[j + 1]?.type === 'str') {
          const specTok = tokens[j + 1];
          let endIdx = j + 1;
          if (tokens[endIdx + 1]?.type === 'punc' && tokens[endIdx + 1].value === ';') {
            endIdx++;
          }
          staticImports.push({
            kind: 'reexport',
            specifier: decodeJsStringLiteral(specTok.value),
            specStart: specTok.start,
            specEnd: specTok.end,
            statementStart: tok.start,
            statementEnd: tokens[endIdx].end,
            line: tok.line,
            column: tok.col,
            localBindings: [],
            reexportedNames: nsExport ? [nsExport] : [],
            hasStarReexport: nsExport === undefined,
            namedBindings: [],
            namespaceExport: nsExport,
            reexportPairs: [],
          });
          i = endIdx;
          continue;
        }
      }

      // `export { a, b as c }` or `export { a, b as c } from '...'`
      if (next.type === 'punc' && next.value === '{') {
        const pairs: Array<{ local: string; exported: string }> = [];
        const names: string[] = [];
        let j = i + 2;
        while (j < tokens.length) {
          const t = tokens[j];
          if (t.type === 'punc' && t.value === '}') {
            j++;
            break;
          }
          if (t.type === 'id') {
            if (tokens[j + 1]?.type === 'id' && tokens[j + 1].value === 'as' && tokens[j + 2]?.type === 'id') {
              const expName = tokens[j + 2].value;
              pairs.push({ local: t.value, exported: expName });
              names.push(expName);
              j += 3;
              continue;
            }
            pairs.push({ local: t.value, exported: t.value });
            names.push(t.value);
          }
          j++;
        }
        if (tokens[j]?.type === 'id' && tokens[j].value === 'from' && tokens[j + 1]?.type === 'str') {
          const specTok = tokens[j + 1];
          let endIdx = j + 1;
          if (tokens[endIdx + 1]?.type === 'punc' && tokens[endIdx + 1].value === ';') {
            endIdx++;
          }
          for (const n of names) {
            exportedNames.add(n);
            if (n === 'default') hasDefaultExport = true;
          }
          staticImports.push({
            kind: 'reexport',
            specifier: decodeJsStringLiteral(specTok.value),
            specStart: specTok.start,
            specEnd: specTok.end,
            statementStart: tok.start,
            statementEnd: tokens[endIdx].end,
            line: tok.line,
            column: tok.col,
            localBindings: [],
            reexportedNames: names,
            hasStarReexport: false,
            namedBindings: [],
            reexportPairs: pairs.map((p) => ({ imported: p.local, exported: p.exported })),
          });
          i = endIdx;
          continue;
        }
        // Local `export { a, b as c };`
        for (const p of pairs) {
          localExportPairs.push(p);
          if (p.exported === 'default') hasDefaultExport = true;
        }
        let endIdx = Math.max(i + 1, j - 1);
        if (tokens[endIdx + 1]?.type === 'punc' && tokens[endIdx + 1].value === ';') {
          endIdx++;
        }
        const stmt = source.slice(tok.start, tokens[endIdx].end);
        const pad = '\n'.repeat((stmt.match(/\n/g) || []).length);
        exportStripSpans.push({
          start: tok.start,
          end: tokens[endIdx].end,
          replacement: pad,
          cjsReplacement: pad,
        });
        i = endIdx;
        continue;
      }
    }

    // Track top-level variable/function/class declarations so runtime globals don't collide
    if (
      tok.value === 'const' ||
      tok.value === 'let' ||
      tok.value === 'var' ||
      tok.value === 'function' ||
      tok.value === 'class'
    ) {
      if (tok.value === 'function' || tok.value === 'class') {
        let nameIdx = i + 1;
        if (tok.value === 'function' && tokens[nameIdx]?.type === 'punc' && tokens[nameIdx].value === '*') {
          nameIdx++;
        }
        if (tokens[nameIdx]?.type === 'id') {
          declaredTopLevelIds.add(tokens[nameIdx].value);
        }
      } else {
        collectDeclarationListBindings(tokens, i + 1, declaredTopLevelIds);
      }
    }

    updateDepths(tok);
  }

  return {
    staticImports,
    dynamicImports,
    importMetaSpans,
    exportStripSpans,
    localExportPairs,
    namedDefaultExport,
    declaredTopLevelIds,
    exportedNames,
    hasDefaultExport,
    usesTopLevelAwait,
  };
}

function buildBindingStatementsFromSpec(
  imp: ScannedImportExportSpec,
  moduleExpr: string,
  useDefaultProp: boolean,
): string {
  const parts: string[] = [];
  if (imp.defaultBinding) {
    parts.push(
      useDefaultProp
        ? `const ${imp.defaultBinding} = (${moduleExpr}.default !== undefined ? ${moduleExpr}.default : ${moduleExpr});`
        : `const ${imp.defaultBinding} = ${moduleExpr};`,
    );
  }
  if (imp.namespaceBinding) {
    parts.push(`const ${imp.namespaceBinding} = ${moduleExpr};`);
  }
  if (imp.namedBindings.length > 0) {
    const destruct = imp.namedBindings
      .map((b) => (b.imported === b.local ? b.local : `${b.imported}: ${b.local}`))
      .join(', ');
    parts.push(`const { ${destruct} } = ${moduleExpr};`);
  }
  if (parts.length === 0) {
    return useDefaultProp ? `${moduleExpr};` : '';
  }
  return parts.join(' ');
}

/**
 * Token/span-based module transformer for synchronous `ExtensionRunner` compilation.
 * Never runs fragile regexes over strings, template literals, or comments.
 */
export function transformJsModuleSource(source: string): string {
  const info = scanEsModule(source);
  const replacements: Array<{ start: number; end: number; text: string }> = [];

  for (const imp of info.staticImports) {
    const stmtText = source.slice(imp.statementStart, imp.statementEnd);
    const newlineCount = (stmtText.match(/\n/g) || []).length;
    const padLines = newlineCount > 0 ? '\n'.repeat(newlineCount) : '';

    if (imp.kind === 'import') {
      if (imp.specifier === 'three') {
        const stmt = buildBindingStatementsFromSpec(imp, '__runtime.THREE', false);
        replacements.push({
          start: imp.statementStart,
          end: imp.statementEnd,
          text: stmt + padLines,
        });
      } else {
        const reqExpr = `__require(${JSON.stringify(imp.specifier)})`;
        const needsTemp =
          (imp.defaultBinding && (imp.namespaceBinding || imp.namedBindings.length > 0)) ||
          (imp.namespaceBinding && imp.namedBindings.length > 0);
        if (needsTemp) {
          const tempVar = `__mod_${imp.statementStart}`;
          const stmt = `const ${tempVar} = ${reqExpr}; ` + buildBindingStatementsFromSpec(imp, tempVar, true);
          replacements.push({
            start: imp.statementStart,
            end: imp.statementEnd,
            text: stmt + padLines,
          });
        } else {
          const stmt = buildBindingStatementsFromSpec(imp, reqExpr, true);
          replacements.push({
            start: imp.statementStart,
            end: imp.statementEnd,
            text: stmt + padLines,
          });
        }
      }
    } else {
      const reqExpr = `__require(${JSON.stringify(imp.specifier)})`;
      if (imp.hasStarReexport) {
        replacements.push({
          start: imp.statementStart,
          end: imp.statementEnd,
          text: `Object.assign(exports, ${reqExpr});${padLines}`,
        });
      } else if (imp.namespaceExport) {
        replacements.push({
          start: imp.statementStart,
          end: imp.statementEnd,
          text: `exports[${JSON.stringify(imp.namespaceExport)}] = ${reqExpr};${padLines}`,
        });
      } else if (imp.reexportPairs.length > 0) {
        const tempVar = `__reexp_${imp.statementStart}`;
        const assigns = imp.reexportPairs
          .map((p) => `exports[${JSON.stringify(p.exported)}] = ${tempVar}[${JSON.stringify(p.imported)}];`)
          .join(' ');
        replacements.push({
          start: imp.statementStart,
          end: imp.statementEnd,
          text: `{ const ${tempVar} = ${reqExpr}; ${assigns} }${padLines}`,
        });
      } else {
        replacements.push({
          start: imp.statementStart,
          end: imp.statementEnd,
          text: `${reqExpr};${padLines}`,
        });
      }
    }
  }

  for (const exp of info.exportStripSpans) {
    replacements.push({
      start: exp.start,
      end: exp.end,
      text: exp.cjsReplacement,
    });
  }

  for (const dyn of info.dynamicImports) {
    const gap = source.slice(dyn.importStart + 6, dyn.parenOpenEnd - 1);
    replacements.push({
      start: dyn.importStart,
      end: dyn.parenOpenEnd,
      text: `__import(${gap}`,
    });
  }

  let code = source;
  replacements.sort((a, b) => b.start - a.start);
  for (const r of replacements) {
    code = code.slice(0, r.start) + r.text + code.slice(r.end);
  }

  const exportLines = Array.from(info.exportedNames)
    .map((n) => `if (typeof ${n} !== 'undefined') exports[${JSON.stringify(n)}] = ${n};`)
    .concat(
      info.localExportPairs.map(
        (p) =>
          `if (typeof ${p.local} !== 'undefined') exports[${JSON.stringify(p.exported)}] = ${p.local};`,
      ),
    )
    .concat(
      info.namedDefaultExport
        ? [
            `if (typeof ${info.namedDefaultExport} !== 'undefined') exports.default = ${info.namedDefaultExport};`,
          ]
        : [],
    )
    .join('\n');

  const runtimeKeys = [
    'THREE',
    'scene',
    'camera',
    'renderer',
    'controls',
    'files',
    'onUpdate',
    'onDispose',
  ].filter((k) => !info.declaredTopLevelIds.has(k));

  const runtimePrelude =
    runtimeKeys.length > 0 ? `const { ${runtimeKeys.join(', ')} } = __runtime;` : '';

  return (
    `"use strict"; ${runtimePrelude} ` +
    code +
    `\n${exportLines}\n` +
    `if (typeof __defaultExport !== 'undefined') { exports.default = __defaultExport; }\n` +
    `if (typeof activate === 'function' && !exports.activate) exports.activate = activate;\n` +
    `if (typeof deactivate === 'function' && !exports.deactivate) exports.deactivate = deactivate;\n`
  );
}
