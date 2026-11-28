import { Indent } from 'lucide-react';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ExtensionFileKind } from '../extensions/ExtensionTypes';
import {
  computeVirtualWindow,
  getCursorLineCol,
  getLineSlice,
  indexDocumentLines,
  tokenizeCodeLine,
} from './codeEditorEngine';

interface CodeEditorProps {
  value: string;
  onChange: (next: string) => void;
  kind: ExtensionFileKind;
  fileName: string;
  isDirty?: boolean;
  compactMode?: boolean;
  jumpToLine?: { line: number; token: number } | null;
  testId?: string;
}

const PADDING_TOP = 12;
const PADDING_X = 12;
const PADDING_BOTTOM = 48;
const OVERSCAN_LINES = 14;

const TOUCH_SYMBOLS: Array<{ label: string; insert: string; title: string }> = [
  { label: 'Tab', insert: '  ', title: 'Insert 2 spaces' },
  { label: '{ }', insert: '{}', title: 'Insert braces' },
  { label: '( )', insert: '()', title: 'Insert parentheses' },
  { label: '[ ]', insert: '[]', title: 'Insert brackets' },
  { label: '=>', insert: '=> ', title: 'Insert arrow function' },
  { label: ';', insert: ';', title: 'Insert semicolon' },
  { label: '=', insert: ' = ', title: 'Insert equals' },
  { label: '.', insert: '.', title: 'Insert dot' },
  { label: "' '", insert: "''", title: 'Insert quotes' },
];

export const CodeEditor = memo(function CodeEditor({
  value,
  onChange,
  kind,
  fileName,
  isDirty = false,
  compactMode = false,
  jumpToLine = null,
  testId,
}: CodeEditorProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const overlayInnerRef = useRef<HTMLPreElement | null>(null);
  const gutterInnerRef = useRef<HTMLDivElement | null>(null);

  const isComposingRef = useRef(false);
  const pendingSelectionRef = useRef<{ start: number; end: number } | null>(null);
  const perFileScrollMemoryRef = useRef<Map<string, { top: number; left: number }>>(new Map());

  const [isMobileSize, setIsMobileSize] = useState<boolean>(() =>
    typeof window !== 'undefined'
      ? window.innerWidth < 768 ||
        (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches)
      : false,
  );
  const [viewportHeight, setViewportHeight] = useState<number>(420);
  const [scrollTop, setScrollTop] = useState<number>(0);
  const [cursor, setCursor] = useState<{ line: number; col: number }>({ line: 1, col: 1 });
  const [displayValue, setDisplayValue] = useState<string>(value);

  const scrollPosRef = useRef<{ top: number; left: number }>({ top: 0, left: 0 });
  const offsetYRef = useRef<number>(0);

  const fontSize = isMobileSize ? 16 : 13;
  const lineHeight = isMobileSize ? 24 : 20;

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mqWidth = window.matchMedia('(max-width: 767px)');
    const mqCoarse = window.matchMedia('(pointer: coarse)');
    const sync = () => setIsMobileSize(mqWidth.matches || mqCoarse.matches);
    sync();
    mqWidth.addEventListener('change', sync);
    mqCoarse.addEventListener('change', sync);
    return () => {
      mqWidth.removeEventListener('change', sync);
      mqCoarse.removeEventListener('change', sync);
    };
  }, []);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const updateSize = () => {
      const h = el.clientHeight;
      if (h > 0) setViewportHeight((prev) => (prev === h ? prev : h));
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Save previous file scroll position and restore target file scroll when switching tabs
  const prevFileNameRef = useRef<string>(fileName);
  useEffect(() => {
    if (prevFileNameRef.current !== fileName) {
      perFileScrollMemoryRef.current.set(prevFileNameRef.current, { ...scrollPosRef.current });
      prevFileNameRef.current = fileName;
    }

    isComposingRef.current = false;
    pendingSelectionRef.current = null;
    const savedScroll = perFileScrollMemoryRef.current.get(fileName) ?? { top: 0, left: 0 };

    const el = textareaRef.current;
    if (el) {
      if (el.value !== value) {
        el.value = value;
      }
      el.scrollTop = savedScroll.top;
      el.scrollLeft = savedScroll.left;
    }
    scrollPosRef.current = savedScroll;
    setDisplayValue(value);
    setScrollTop(savedScroll.top);
    setCursor({ line: 1, col: 1 });
  }, [fileName]);

  // Synchronize external value changes into the DOM textarea without interrupting active IME composition
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!isComposingRef.current) {
      if (el && el.value !== value) {
        const prevStart = el.selectionStart;
        const prevEnd = el.selectionEnd;
        const prevTop = el.scrollTop;
        const prevLeft = el.scrollLeft;
        el.value = value;
        if (pendingSelectionRef.current) {
          const { start, end } = pendingSelectionRef.current;
          pendingSelectionRef.current = null;
          el.setSelectionRange(start, end);
        } else if (document.activeElement === el && prevStart !== null && prevEnd !== null) {
          const max = value.length;
          el.setSelectionRange(Math.min(prevStart, max), Math.min(prevEnd, max));
        }
        el.scrollTop = prevTop;
        el.scrollLeft = prevLeft;
      } else if (el && pendingSelectionRef.current) {
        const { start, end } = pendingSelectionRef.current;
        pendingSelectionRef.current = null;
        el.setSelectionRange(start, end);
      }
      setDisplayValue((prev) => (prev === value ? prev : value));
    }
  }, [value]);

  const activeText = displayValue;
  const lineIndex = useMemo(() => indexDocumentLines(activeText), [activeText]);

  const virtualWindow = useMemo(
    () =>
      computeVirtualWindow(
        lineIndex.lineCount,
        scrollTop,
        viewportHeight,
        lineHeight,
        OVERSCAN_LINES,
      ),
    [lineIndex.lineCount, scrollTop, viewportHeight, lineHeight],
  );

  offsetYRef.current = virtualWindow.offsetY;

  const visibleLines = useMemo(() => {
    const rows: Array<{
      lineNumber: number;
      tokens: ReturnType<typeof tokenizeCodeLine>;
    }> = [];
    for (let i = virtualWindow.startLine; i < virtualWindow.endLine; i++) {
      const rawLine = getLineSlice(activeText, lineIndex, i);
      rows.push({
        lineNumber: i + 1,
        tokens: tokenizeCodeLine(rawLine, kind),
      });
    }
    return rows;
  }, [activeText, lineIndex, virtualWindow.startLine, virtualWindow.endLine, kind]);

  const syncOverlayTransform = useCallback((top: number, left: number, offsetY: number) => {
    if (overlayInnerRef.current) {
      overlayInnerRef.current.style.transform = `translate3d(${PADDING_X - left}px, ${
        PADDING_TOP + offsetY - top
      }px, 0)`;
    }
    if (gutterInnerRef.current) {
      gutterInnerRef.current.style.transform = `translate3d(0, ${
        PADDING_TOP + offsetY - top
      }px, 0)`;
    }
  }, []);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    const top = el ? el.scrollTop : scrollPosRef.current.top;
    const left = el ? el.scrollLeft : scrollPosRef.current.left;
    scrollPosRef.current = { top, left };
    syncOverlayTransform(top, left, virtualWindow.offsetY);
  }, [virtualWindow.offsetY, syncOverlayTransform, activeText, lineHeight]);

  const handleScroll = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    const top = el.scrollTop;
    const left = el.scrollLeft;
    scrollPosRef.current = { top, left };
    syncOverlayTransform(top, left, offsetYRef.current);

    const firstVisible = Math.floor(top / lineHeight);
    const lastVisible = Math.ceil((top + Math.max(lineHeight, el.clientHeight)) / lineHeight);
    const edgeMargin = 4;
    if (
      (virtualWindow.startLine > 0 && firstVisible - edgeMargin < virtualWindow.startLine) ||
      (virtualWindow.endLine < lineIndex.lineCount &&
        lastVisible + edgeMargin > virtualWindow.endLine)
    ) {
      setScrollTop(top);
    }
  }, [lineHeight, virtualWindow.startLine, virtualWindow.endLine, lineIndex.lineCount, syncOverlayTransform]);

  // Jump to diagnostic line when requested
  useEffect(() => {
    if (!jumpToLine || jumpToLine.line < 1) return;
    const el = textareaRef.current;
    if (!el) return;
    const targetIdx = Math.min(Math.max(0, jumpToLine.line - 1), lineIndex.lineCount - 1);
    const offset = lineIndex.starts[targetIdx] ?? 0;
    const targetScrollTop = Math.max(0, targetIdx * lineHeight - Math.floor(el.clientHeight / 3));
    el.focus();
    el.setSelectionRange(offset, offset);
    el.scrollTop = targetScrollTop;
    scrollPosRef.current = { top: targetScrollTop, left: 0 };
    setScrollTop(targetScrollTop);
    setCursor({ line: targetIdx + 1, col: 1 });
    syncOverlayTransform(targetScrollTop, 0, offsetYRef.current);
  }, [jumpToLine, lineIndex, lineHeight, syncOverlayTransform]);

  const updateCursorFromSelection = useCallback(
    (textSource = activeText) => {
      const el = textareaRef.current;
      if (!el) return;
      const pos = el.selectionStart ?? 0;
      const idx = textSource === activeText ? lineIndex : indexDocumentLines(textSource);
      const nextCursor = getCursorLineCol(idx, pos);
      setCursor((prev) =>
        prev.line === nextCursor.line && prev.col === nextCursor.col ? prev : nextCursor,
      );
    },
    [activeText, lineIndex],
  );

  const insertTextAtCursor = useCallback(
    (snippet: string, caretInsidePair = false) => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const current = el.value;
      const start = el.selectionStart ?? current.length;
      const end = el.selectionEnd ?? current.length;
      const next = current.slice(0, start) + snippet + current.slice(end);
      const nextCaret = caretInsidePair ? start + Math.floor(snippet.length / 2) : start + snippet.length;
      pendingSelectionRef.current = { start: nextCaret, end: nextCaret };
      el.value = next;
      el.setSelectionRange(nextCaret, nextCaret);
      pendingSelectionRef.current = null;
      isComposingRef.current = false;
      setDisplayValue(next);
      onChange(next);
      updateCursorFromSelection(next);
    },
    [onChange, updateCursorFromSelection],
  );

  const focusEditor = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    if (document.activeElement !== el) {
      el.focus({ preventScroll: true });
    }
  }, []);

  const gutterDigits = Math.max(2, String(lineIndex.lineCount).length);
  const gutterWidth = Math.max(40, gutterDigits * 9 + 18);

  return (
    <div
      data-testid="code-editor-container"
      data-line-count={lineIndex.lineCount}
      data-rendered-lines={visibleLines.length}
      className="flex-1 flex flex-col min-h-[160px] bg-[#090b10] overflow-hidden"
    >
      {/* Slim Editor Status Strip */}
      <div
        className={`${
          compactMode ? 'h-8' : 'h-9'
        } px-2.5 bg-[#0f131b] border-b border-white/[0.07] flex items-center justify-between gap-2 shrink-0`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[11px] font-mono-tabular text-neutral-200 truncate">
            {fileName}
            {isDirty ? ' *' : ''}
          </span>
          <span className="text-[11px] font-mono-tabular text-neutral-500 shrink-0">
            {lineIndex.lineCount}L · Ln {cursor.line}:{cursor.col}
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => insertTextAtCursor('  ')}
            className="min-h-[28px] px-2 rounded-sm bg-[#181d28] hover:bg-[#232a3a] border border-white/10 text-[11px] font-mono-tabular text-neutral-200 flex items-center gap-1 shrink-0"
            title="Insert 2-space indent"
          >
            <Indent className="w-3 h-3" />
            <span>Indent</span>
          </button>
        </div>
      </div>

      {/* Virtualized Line Gutter + Single-Scroller Textarea + Synchronized Highlight Overlay */}
      <div className="flex-1 flex min-h-0 relative overflow-hidden">
        {/* Line Number Gutter (tapping gutter focuses editor on touch devices) */}
        <div
          aria-hidden="true"
          data-testid="code-editor-gutter"
          onClick={focusEditor}
          style={{
            width: `${gutterWidth}px`,
            fontSize: `${fontSize}px`,
            lineHeight: `${lineHeight}px`,
          }}
          className="relative overflow-hidden select-none bg-[#0b0e14] border-r border-white/[0.06] shrink-0 font-mono-tabular cursor-text"
        >
          <div
            ref={gutterInnerRef}
            className="absolute left-0 right-0 top-0 pr-2 pl-1 text-right will-change-transform"
          >
            {visibleLines.map((row) => (
              <div
                key={row.lineNumber}
                style={{ height: `${lineHeight}px`, lineHeight: `${lineHeight}px` }}
                className={row.lineNumber === cursor.line ? 'text-neutral-200' : 'text-neutral-600'}
              >
                {row.lineNumber}
              </div>
            ))}
          </div>
        </div>

        {/* Code Viewport: Single native scroller (<textarea>) + non-interfering virtual highlight layer */}
        <div
          onClick={focusEditor}
          className="relative flex-1 min-w-0 min-h-0 overflow-hidden bg-[#090b10]"
        >
          {/* Virtualized Syntax Highlight Layer */}
          <div
            aria-hidden="true"
            className="pointer-events-none select-none absolute inset-0 overflow-hidden z-[1]"
          >
            <pre
              ref={overlayInnerRef}
              data-testid="code-editor-highlight"
              style={{
                fontFamily: 'var(--font-mono)',
                fontSize: `${fontSize}px`,
                lineHeight: `${lineHeight}px`,
                tabSize: 2,
                letterSpacing: '0px',
                fontVariantLigatures: 'none',
                fontFeatureSettings: '"liga" 0, "calt" 0',
              }}
              className="absolute left-0 top-0 m-0 p-0 whitespace-pre will-change-transform"
            >
              {visibleLines.map((row) => (
                <div
                  key={row.lineNumber}
                  style={{
                    height: `${lineHeight}px`,
                    lineHeight: `${lineHeight}px`,
                  }}
                  className={`whitespace-pre ${
                    row.lineNumber === cursor.line ? 'bg-white/[0.03]' : ''
                  }`}
                >
                  {row.tokens.length === 0 ? (
                    <span> </span>
                  ) : (
                    row.tokens.map((tok, j) => (
                      <span key={j} className={tok.className}>
                        {tok.text}
                      </span>
                    ))
                  )}
                </div>
              ))}
            </pre>
          </div>

          {/* True Single Scroll Container & Native Textarea Input Surface */}
          <textarea
            ref={textareaRef}
            data-testid={testId}
            aria-label={`Code editor for ${fileName}`}
            defaultValue={value}
            inputMode="text"
            enterKeyHint="enter"
            onCompositionStart={() => {
              isComposingRef.current = true;
            }}
            onCompositionUpdate={(e) => {
              const nextVal = e.currentTarget.value;
              setDisplayValue(nextVal);
              onChange(nextVal);
              handleScroll();
            }}
            onCompositionEnd={(e) => {
              isComposingRef.current = false;
              const nextVal = e.currentTarget.value;
              setDisplayValue(nextVal);
              onChange(nextVal);
              handleScroll();
              updateCursorFromSelection(nextVal);
            }}
            onChange={(e) => {
              const nextVal = e.currentTarget.value;
              setDisplayValue(nextVal);
              onChange(nextVal);
              handleScroll();
              updateCursorFromSelection(nextVal);
            }}
            onBlur={() => {
              if (isComposingRef.current) {
                isComposingRef.current = false;
                const el = textareaRef.current;
                if (el) {
                  setDisplayValue(el.value);
                  onChange(el.value);
                }
              }
            }}
            onScroll={handleScroll}
            onKeyUp={() => updateCursorFromSelection()}
            onClick={() => updateCursorFromSelection()}
            onSelect={() => updateCursorFromSelection()}
            onFocus={() => {
              handleScroll();
              updateCursorFromSelection();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Tab' && !isComposingRef.current) {
                e.preventDefault();
                insertTextAtCursor('  ');
              }
            }}
            spellCheck={false}
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect="off"
            data-gramm="false"
            data-gramm_editor="false"
            data-enable-grammarly="false"
            wrap="off"
            style={{
              fontFamily: 'var(--font-mono)',
              fontSize: `${fontSize}px`,
              lineHeight: `${lineHeight}px`,
              padding: `${PADDING_TOP}px ${PADDING_X}px ${PADDING_BOTTOM}px ${PADDING_X}px`,
              tabSize: 2,
              letterSpacing: '0px',
              fontVariantLigatures: 'none',
              fontFeatureSettings: '"liga" 0, "calt" 0',
              overscrollBehavior: 'contain',
              WebkitOverflowScrolling: 'touch',
              WebkitTextFillColor: 'transparent',
              color: 'transparent',
              caretColor: '#ffffff',
              touchAction: 'manipulation',
            }}
            className="absolute inset-0 z-[2] block w-full h-full m-0 border-0 bg-transparent caret-white whitespace-pre overflow-auto resize-none focus:outline-none selection:bg-blue-500/35"
          />
        </div>
      </div>

      {/* Touch Quick-Symbol Accessory Strip on mobile/touch viewports (never steals textarea focus) */}
      {isMobileSize && (
        <div
          data-testid="mobile-code-accessory"
          className="h-10 px-2 bg-[#10141d] border-t border-white/[0.08] flex items-center gap-1.5 overflow-x-auto shrink-0"
        >
          {TOUCH_SYMBOLS.map((sym) => (
            <button
              key={sym.label}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() =>
                insertTextAtCursor(
                  sym.insert,
                  sym.insert === '{}' ||
                    sym.insert === '()' ||
                    sym.insert === '[]' ||
                    sym.insert === "''",
                )
              }
              title={sym.title}
              className="min-h-[34px] px-2.5 rounded-sm bg-[#191f2c] active:bg-blue-600 border border-white/10 text-xs font-mono-tabular text-neutral-100 shrink-0"
            >
              {sym.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
});
