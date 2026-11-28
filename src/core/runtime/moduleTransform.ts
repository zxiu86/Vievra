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
}

export interface ScannedModuleInfo {
  staticImports: ScannedImportExportSpec[];
  dynamicImports: ScannedDynamicImport[];
  exportStripSpans: ScannedExportStripSpan[];
  declaredTopLevelIds: Set<string>;
  exportedNames: Set<string>;
  hasDefaultExport: boolean;
  usesTopLevelAwait: boolean;
}

export function resolveRelativeModulePath(fromFile: string, spec: string): string {
  const cleanSpec = spec.replace(/\\/g, '/').replace(/^\.\//, '');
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

function isIdentStart(ch: number): boolean {
  return (
    (ch >= 65 && ch <= 90) ||
    (ch >= 97 && ch <= 122) ||
    ch === 95 ||
    ch === 36 ||
    ch >= 128
  );
}

function isIdentPart(ch: number): boolean {
  return isIdentStart(ch) || (ch >= 48 && ch <= 57);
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
  let braceDepth = 0;

  const canStartRegex = (): boolean => {
    const prev = tokens[tokens.length - 1];
    if (!prev) return true;
    if (prev.type === 'punc') {
      return (
        prev.value !== ')' &&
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

    // Whitespace & newlines
    if (ch === 32 || ch === 9 || ch === 11 || ch === 12 || ch === 13) {
      i++;
      continue;
    }
    if (ch === 10) {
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
    if (ch === 123 /* { */) braceDepth++;
    else if (ch === 125 /* } */ && braceDepth > 0) braceDepth--;

    let pLen = 1;
    const two = source.slice(i, i + 2);
    if (two === '++' || two === '--' || two === '=>' || two === '...') {
      pLen = two === '...' ? 3 : 2;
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

function collectPatternBindings(
  tokens: Token[],
  startIdx: number,
  outIds: Set<string>,
): number {
  let idx = startIdx;
  let depth = 0;
  while (idx < tokens.length) {
    const t = tokens[idx];
    if (t.type === 'punc') {
      if (t.value === '{' || t.value === '[') {
        depth++;
        idx++;
        continue;
      }
      if (t.value === '}' || t.value === ']') {
        depth--;
        idx++;
        if (depth <= 0) break;
        continue;
      }
      if (t.value === '=' && depth === 0) break;
      if ((t.value === ',' || t.value === ';') && depth === 0) break;
      if (t.value === ':') {
        idx++;
        continue;
      }
    }
    if (t.type === 'id') {
      const next = tokens[idx + 1];
      if (depth > 0 && next?.type === 'punc' && next.value === ':') {
        idx += 2;
        continue;
      }
      if (t.value !== 'true' && t.value !== 'false' && t.value !== 'null' && t.value !== 'undefined') {
        outIds.add(t.value);
      }
      if (depth === 0) {
        idx++;
        break;
      }
    }
    idx++;
  }
  return idx;
}

export function scanEsModule(source: string): ScannedModuleInfo {
  const tokens = tokenizeJs(source);
  const staticImports: ScannedImportExportSpec[] = [];
  const dynamicImports: ScannedDynamicImport[] = [];
  const exportStripSpans: ScannedExportStripSpan[] = [];
  const declaredTopLevelIds = new Set<string>();
  const exportedNames = new Set<string>();
  let hasDefaultExport = false;
  let usesTopLevelAwait = false;

  let parenDepth = 0;
  let braceDepth = 0;
  let bracketDepth = 0;

  const updateDepths = (t: Token) => {
    if (t.type === 'tpl_head') braceDepth++;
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

    if (!isPropertyName && tok.type === 'id' && tok.value === 'await' && atTopLevel) {
      usesTopLevelAwait = true;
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
        } else if (t.type === 'punc' && t.value === '}') {
          inBraces = false;
        } else if (t.type === 'id') {
          if (t.value === 'as' && tokens[j + 1]?.type === 'id') {
            localBindings.push(tokens[j + 1].value);
            declaredTopLevelIds.add(tokens[j + 1].value);
            j++;
          } else if (
            !(tokens[j + 1]?.type === 'id' && tokens[j + 1].value === 'as') &&
            t.value !== 'type'
          ) {
            localBindings.push(t.value);
            declaredTopLevelIds.add(t.value);
          }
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
        const isNamedDecl =
          (afterDefault?.type === 'id' &&
            (afterDefault.value === 'function' || afterDefault.value === 'class') &&
            tokens[i + 3]?.type === 'id') ||
          (afterDefault?.type === 'id' &&
            afterDefault.value === 'async' &&
            tokens[i + 3]?.type === 'id' &&
            tokens[i + 3].value === 'function' &&
            tokens[i + 4]?.type === 'id');
        if (
          afterDefault?.type === 'id' &&
          (afterDefault.value === 'function' || afterDefault.value === 'class') &&
          tokens[i + 3]?.type === 'id'
        ) {
          declaredTopLevelIds.add(tokens[i + 3].value);
        } else if (
          afterDefault?.type === 'id' &&
          afterDefault.value === 'async' &&
          tokens[i + 3]?.type === 'id' &&
          tokens[i + 3].value === 'function' &&
          tokens[i + 4]?.type === 'id'
        ) {
          declaredTopLevelIds.add(tokens[i + 4].value);
        }
        if (isNamedDecl) {
          const defaultGap = source.slice(tok.start, afterDefault.start);
          exportStripSpans.push({
            start: tok.start,
            end: afterDefault.start,
            replacement: '\n'.repeat((defaultGap.match(/\n/g) || []).length),
          });
        } else {
          const defaultGap = source.slice(tok.start, next.end);
          exportStripSpans.push({
            start: tok.start,
            end: next.end,
            replacement: 'void' + '\n'.repeat((defaultGap.match(/\n/g) || []).length),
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
        exportStripSpans.push({
          start: tok.start,
          end: next.start,
          replacement: '\n'.repeat((gap.match(/\n/g) || []).length),
        });
        if (next.value === 'function' || next.value === 'class') {
          if (tokens[i + 2]?.type === 'id') {
            declaredTopLevelIds.add(tokens[i + 2].value);
            exportedNames.add(tokens[i + 2].value);
          }
        } else {
          const declIds = new Set<string>();
          collectPatternBindings(tokens, i + 2, declIds);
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
        tokens[i + 2].value === 'function' &&
        tokens[i + 3]?.type === 'id'
      ) {
        const gap = source.slice(tok.start, next.start);
        exportStripSpans.push({
          start: tok.start,
          end: next.start,
          replacement: '\n'.repeat((gap.match(/\n/g) || []).length),
        });
        declaredTopLevelIds.add(tokens[i + 3].value);
        exportedNames.add(tokens[i + 3].value);
        updateDepths(tok);
        continue;
      }

      // `export * from '...'` or `export * as ns from '...'`
      if (next.type === 'punc' && next.value === '*') {
        let j = i + 2;
        let nsExport: string | null = null;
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
            hasStarReexport: nsExport === null,
          });
          i = endIdx;
          continue;
        }
      }

      // `export { a, b as c }` or `export { a, b as c } from '...'`
      if (next.type === 'punc' && next.value === '{') {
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
              names.push(tokens[j + 2].value);
              exportedNames.add(tokens[j + 2].value);
              j += 2;
            } else {
              names.push(t.value);
              exportedNames.add(t.value);
            }
          }
          j++;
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
            reexportedNames: names,
            hasStarReexport: false,
          });
          i = endIdx;
          continue;
        }
        // Local `export { a, b as c };`
        let endIdx = Math.max(i + 1, j - 1);
        if (tokens[endIdx + 1]?.type === 'punc' && tokens[endIdx + 1].value === ';') {
          endIdx++;
        }
        const stmt = source.slice(tok.start, tokens[endIdx].end);
        exportStripSpans.push({
          start: tok.start,
          end: tokens[endIdx].end,
          replacement: '\n'.repeat((stmt.match(/\n/g) || []).length),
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
        if (tokens[i + 1]?.type === 'id') {
          declaredTopLevelIds.add(tokens[i + 1].value);
        }
      } else {
        collectPatternBindings(tokens, i + 1, declaredTopLevelIds);
      }
    }

    updateDepths(tok);
  }

  return {
    staticImports,
    dynamicImports,
    exportStripSpans,
    declaredTopLevelIds,
    exportedNames,
    hasDefaultExport,
    usesTopLevelAwait,
  };
}

/**
 * Synchronous CommonJS-backed transformer used by `ExtensionRunner` (keeps synchronous API intact)
 * while fixing multiline imports, re-exports, and comment/string false positives using `scanEsModule`.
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
        if (stmtText.includes('{')) {
          const inner = /\{([^}]+)\}/.exec(stmtText)?.[1] ?? '';
          const mapped = inner
            .split(',')
            .map((s) => s.trim().replace(/\s+as\s+/g, ': '))
            .filter(Boolean)
            .join(', ');
          replacements.push({
            start: imp.statementStart,
            end: imp.statementEnd,
            text: (mapped ? `const { ${mapped} } = THREE;` : '') + padLines,
          });
        } else {
          replacements.push({
            start: imp.statementStart,
            end: imp.statementEnd,
            text: `/* THREE provided by runtime */${padLines}`,
          });
        }
      } else {
        const reqCall = `__require(${JSON.stringify(imp.specifier)})`;
        const beforeFrom = stmtText.slice(0, imp.specStart - imp.statementStart).replace(/\bfrom\s*$/, '').replace(/^import\s*/, '').trim();
        let codeOut = '';
        if (!beforeFrom) {
          codeOut = `${reqCall};`;
        } else if (beforeFrom.startsWith('*')) {
          const nsName = beforeFrom.replace(/^\*\s*as\s+/, '').trim();
          codeOut = `const ${nsName} = ${reqCall};`;
        } else if (beforeFrom.startsWith('{')) {
          const inner = /\{([^}]+)\}/.exec(beforeFrom)?.[1] ?? '';
          const mapped = inner
            .split(',')
            .map((s) => s.trim().replace(/\s+as\s+/g, ': '))
            .filter(Boolean)
            .join(', ');
          codeOut = `const { ${mapped} } = ${reqCall};`;
        } else {
          const commaIdx = beforeFrom.indexOf(',');
          if (commaIdx === -1) {
            codeOut = `const ${beforeFrom} = (${reqCall}.default !== undefined ? ${reqCall}.default : ${reqCall});`;
          } else {
            const defName = beforeFrom.slice(0, commaIdx).trim();
            const rest = beforeFrom.slice(commaIdx + 1).trim();
            const partA = `const ${defName} = (${reqCall}.default !== undefined ? ${reqCall}.default : ${reqCall});`;
            let partB = '';
            if (rest.startsWith('*')) {
              const nsName = rest.replace(/^\*\s*as\s+/, '').trim();
              partB = ` const ${nsName} = ${reqCall};`;
            } else if (rest.startsWith('{')) {
              const inner = /\{([^}]+)\}/.exec(rest)?.[1] ?? '';
              const mapped = inner
                .split(',')
                .map((s) => s.trim().replace(/\s+as\s+/g, ': '))
                .filter(Boolean)
                .join(', ');
              partB = ` const { ${mapped} } = ${reqCall};`;
            }
            codeOut = partA + partB;
          }
        }
        replacements.push({
          start: imp.statementStart,
          end: imp.statementEnd,
          text: codeOut + padLines,
        });
      }
    } else {
      // reexport
      const reqCall = `__require(${JSON.stringify(imp.specifier)})`;
      if (imp.hasStarReexport) {
        replacements.push({
          start: imp.statementStart,
          end: imp.statementEnd,
          text: `Object.assign(exports, ${reqCall});${padLines}`,
        });
      } else {
        const inner = /\{([^}]+)\}/.exec(stmtText)?.[1] ?? '';
        const assigns = inner
          .split(',')
          .map((s) => {
            const parts = s.trim().split(/\s+as\s+/);
            const src = parts[0]?.trim();
            const dst = (parts[1] ?? parts[0])?.trim();
            return src && dst ? `exports.${dst} = ${reqCall}.${src};` : '';
          })
          .filter(Boolean)
          .join(' ');
        replacements.push({
          start: imp.statementStart,
          end: imp.statementEnd,
          text: assigns + padLines,
        });
      }
    }
  }

  let code = source;
  replacements.sort((a, b) => b.start - a.start);
  for (const r of replacements) {
    code = code.slice(0, r.start) + r.text + code.slice(r.end);
  }

  const exportedNames = Array.from(info.exportedNames);
  const namedExportLines: string[] = [];
  code = code.replace(/^\s*export\s+\{([^}]+)\}\s*;?/gm, (_m, specifiers: string) => {
    for (const rawSpec of specifiers.split(',')) {
      const trimmed = rawSpec.trim();
      if (!trimmed) continue;
      const parts = trimmed.split(/\s+as\s+/);
      const localName = parts[0].trim();
      const exportName = (parts[1] ?? parts[0]).trim();
      if (localName && exportName) {
        namedExportLines.push(
          `if (typeof ${localName} !== 'undefined') exports.${exportName} = ${localName};`,
        );
      }
    }
    return '';
  });

  code = code.replace(
    /\bexport\s+(async\s+)?function\s+([A-Za-z_$][\w$]*)/g,
    (_m, asyncKw = '', fnName) => `${asyncKw}function ${fnName}`,
  );
  code = code.replace(/\bexport\s+(const|let|var)\s+([A-Za-z_$][\w$]*)/g, '$1 $2');
  code = code.replace(/\bexport\s+class\s+([A-Za-z_$][\w$]*)/g, 'class $1');
  code = code.replace(/\bexport\s+default\s+/g, 'const __defaultExport = ');

  const exportLines = exportedNames
    .map((n) => `if (typeof ${n} !== 'undefined') exports.${n} = ${n};`)
    .concat(namedExportLines)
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

  return `
    "use strict";
    ${runtimePrelude}
    ${code}
    ${exportLines}
    if (typeof __defaultExport !== 'undefined') {
      exports.default = __defaultExport;
    }
    if (typeof activate === 'function' && !exports.activate) exports.activate = activate;
    if (typeof deactivate === 'function' && !exports.deactivate) exports.deactivate = deactivate;
  `;
}
