import { Indent } from 'lucide-react';
import { useMemo, useRef } from 'react';
import type { ExtensionFileKind } from '../extensions/ExtensionTypes';

interface CodeEditorProps {
  value: string;
  onChange: (next: string) => void;
  kind: ExtensionFileKind;
  fileName: string;
  testId?: string;
}

interface Token {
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
]);

function tokenizeLine(line: string, kind: ExtensionFileKind): Token[] {
  if (kind === 'text') {
    return [{ text: line, className: 'text-neutral-200' }];
  }

  const tokens: Token[] = [];
  const pattern =
    /(\/\/.*$|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|\b0x[0-9a-fA-F]+\b|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][\w$]*\b)/g;

  let lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = pattern.exec(line)) !== null) {
    if (m.index > lastIndex) {
      tokens.push({ text: line.slice(lastIndex, m.index), className: 'text-neutral-400' });
    }
    const word = m[0];
    if (word.startsWith('//') || word.startsWith('/*')) {
      tokens.push({ text: word, className: 'text-neutral-500 italic' });
    } else if (word.startsWith("'") || word.startsWith('"') || word.startsWith('`')) {
      tokens.push({
        text: word,
        className: kind === 'json' ? 'text-sky-300' : 'text-emerald-300',
      });
    } else if (/^(0x|\d)/.test(word)) {
      tokens.push({ text: word, className: 'text-amber-300' });
    } else if (JS_KEYWORDS.has(word)) {
      tokens.push({ text: word, className: 'text-violet-400 font-medium' });
    } else if (RUNTIME_GLOBALS.has(word)) {
      tokens.push({ text: word, className: 'text-sky-400' });
    } else {
      tokens.push({ text: word, className: 'text-neutral-100' });
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < line.length) {
    tokens.push({ text: line.slice(lastIndex), className: 'text-neutral-400' });
  }
  return tokens;
}

export function CodeEditor({ value, onChange, kind, fileName, testId }: CodeEditorProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const lines = useMemo(() => value.split('\n'), [value]);
  const highlightedLines = useMemo(
    () => lines.map((line) => tokenizeLine(line, kind)),
    [lines, kind],
  );

  const insertTextAtCursor = (snippet: string) => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? value.length;
    const next = value.slice(0, start) + snippet + value.slice(end);
    onChange(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + snippet.length, start + snippet.length);
    });
  };

  return (
    <div className="flex-1 flex flex-col min-h-[220px] bg-[#090b10] border border-white/12 rounded-md overflow-hidden">
      {/* Compact Editor Bar */}
      <div className="h-9 px-2.5 bg-[#0f1219] border-b border-white/[0.07] flex items-center justify-between gap-2 shrink-0">
        <span className="text-[11px] font-mono-tabular text-neutral-300 truncate">
          {fileName} · {lines.length} lines
        </span>
        <button
          type="button"
          onClick={() => insertTextAtCursor('  ')}
          className="min-h-[28px] px-2 rounded bg-[#181d28] hover:bg-[#232a3a] border border-white/10 text-[11px] font-mono-tabular text-neutral-200 flex items-center gap-1 shrink-0"
          title="Insert 2-space indent"
        >
          <Indent className="w-3 h-3" />
          <span>Indent</span>
        </button>
      </div>

      {/* Synchronized Line Numbers + Syntax Highlighting + Caret Textarea */}
      <div className="flex-1 overflow-auto flex font-mono-tabular text-base md:text-[13px] leading-[24px] md:leading-[20px]">
        <div
          aria-hidden="true"
          className="select-none text-right pr-2.5 pl-2 py-3 text-neutral-600 bg-[#0b0d13] border-r border-white/[0.06] shrink-0"
        >
          {lines.map((_, idx) => (
            <div key={idx}>{idx + 1}</div>
          ))}
        </div>

        <div className="relative grid flex-1 min-w-0">
          <pre
            aria-hidden="true"
            className="col-start-1 row-start-1 m-0 p-3 whitespace-pre pointer-events-none select-none min-h-full min-w-full"
          >
            {highlightedLines.map((tokens, i) => (
              <div key={i} className="min-h-[24px] md:min-h-[20px]">
                {tokens.length === 0 ? (
                  <span> </span>
                ) : (
                  tokens.map((tok, j) => (
                    <span key={j} className={tok.className}>
                      {tok.text}
                    </span>
                  ))
                )}
              </div>
            ))}
          </pre>

          <textarea
            ref={textareaRef}
            data-testid={testId}
            aria-label={`Code editor for ${fileName}`}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Tab') {
                e.preventDefault();
                insertTextAtCursor('  ');
              }
            }}
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            wrap="off"
            className="col-start-1 row-start-1 w-full h-full m-0 p-3 bg-transparent text-transparent caret-white whitespace-pre overflow-hidden resize-none focus:outline-none selection:bg-blue-500/35"
          />
        </div>
      </div>
    </div>
  );
}
