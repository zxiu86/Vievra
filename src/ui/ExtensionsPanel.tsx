import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  Code2,
  Download,
  FileCode2,
  FilePlus2,
  FileUp,
  FolderUp,
  History,
  Info,
  Maximize2,
  Minimize2,
  Play,
  Plus,
  Power,
  RefreshCw,
  Save,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { inferFileKind } from '../extensions/ExtensionRunner';
import {
  NEW_EXTENSION_TEMPLATE,
  type ExtensionFile,
  type ExtensionManifest,
  type ExtensionRecord,
  type ExtensionVersionSnapshot,
} from '../extensions/ExtensionTypes';
import { CodeEditor } from './CodeEditor';

interface EditorState {
  mode: 'create' | 'edit';
  manifest: ExtensionManifest;
  files: Record<string, ExtensionFile>;
  versions: ExtensionVersionSnapshot[];
  activeFilePath: string;
  isActive: boolean;
  errorMessage?: string;
}

interface ExtensionsPanelProps {
  open: boolean;
  onClose: () => void;
  extensions: ExtensionRecord[];
  onActivate: (id: string) => Promise<{ ok: boolean; error?: string }>;
  onDisable: (id: string) => Promise<void>;
  onReload: (id: string) => Promise<{ ok: boolean; error?: string }>;
  onRemove: (id: string) => Promise<void>;
  onSwitchVersion: (id: string, version: string) => Promise<{ ok: boolean; error?: string }>;
  onExportExtension: (id: string) => void;
  onSaveExtension: (
    manifest: ExtensionManifest,
    files: Record<string, ExtensionFile>,
    isNew: boolean,
    options: { runAfter: boolean; saveVersion: boolean },
  ) => Promise<{ ok: boolean; error?: string }>;
  onImportFiles: (files: FileList) => Promise<{ ok: boolean; error?: string }>;
}

function createDraftExtension(): EditorState {
  const suffix = Math.random().toString(36).slice(2, 6);
  const now = Date.now();
  const manifest: ExtensionManifest = {
    id: `ext.world-${suffix}`,
    name: 'New World Extension',
    version: '1.0.0',
    author: 'Creator',
    description: 'Native Three.js extension.',
    entry: 'index.js',
  };
  const files: Record<string, ExtensionFile> = {
    'index.js': {
      path: 'index.js',
      content: NEW_EXTENSION_TEMPLATE,
      kind: 'js',
      updatedAt: now,
    },
  };
  return {
    mode: 'create',
    manifest,
    files,
    versions: [],
    activeFilePath: 'index.js',
    isActive: false,
  };
}

export function ExtensionsPanel(props: ExtensionsPanelProps) {
  const {
    open,
    onClose,
    extensions,
    onActivate,
    onDisable,
    onReload,
    onRemove,
    onSwitchVersion,
    onExportExtension,
    onSaveExtension,
    onImportFiles,
  } = props;

  const [editor, setEditor] = useState<EditorState | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [mobileExpanded, setMobileExpanded] = useState(false);
  const [editorMaximized, setEditorMaximized] = useState(false);
  const [visualViewportHeight, setVisualViewportHeight] = useState<number | null>(null);

  const [docsOpen, setDocsOpen] = useState(false);
  const [metaOpen, setMetaOpen] = useState(false);
  const [newFileOpen, setNewFileOpen] = useState(false);
  const [newFileName, setNewFileName] = useState('');
  const [editorNotice, setEditorNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const asideRef = useRef<HTMLElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (folderInputRef.current) {
      folderInputRef.current.setAttribute('webkitdirectory', '');
      folderInputRef.current.setAttribute('directory', '');
    }
  }, [open, editor]);

  const isEditing = editor !== null;

  // Mobile virtual keyboard height adaptation via visualViewport so soft keyboards
  // never cover the active editor line, filename input, or Save / Save & Run bar.
  useEffect(() => {
    if (!open || !isEditing || typeof window === 'undefined' || !window.visualViewport) {
      setVisualViewportHeight(null);
      return;
    }
    const vv = window.visualViewport;
    const syncVv = () => {
      if (window.innerWidth >= 768) {
        setVisualViewportHeight(null);
        return;
      }
      const parentTop = asideRef.current?.parentElement?.getBoundingClientRect().top ?? 48;
      const topOffset = Math.max(0, parentTop);
      const available = Math.max(220, Math.floor(vv.height - topOffset));
      // Only apply explicit height override when virtual keyboard visibly shrinks viewport
      if (vv.height < window.innerHeight - 60) {
        setVisualViewportHeight((prev) => (prev === available ? prev : available));
      } else {
        setVisualViewportHeight((prev) => (prev === null ? null : null));
      }
    };
    syncVv();
    vv.addEventListener('resize', syncVv);
    return () => {
      vv.removeEventListener('resize', syncVv);
    };
  }, [open, isEditing]);

  const handleCodeChange = useCallback((nextContent: string) => {
    setEditor((s) => {
      if (!s) return s;
      const current = s.files[s.activeFilePath] ?? {
        path: s.activeFilePath,
        content: '',
        kind: inferFileKind(s.activeFilePath),
        updatedAt: Date.now(),
      };
      if (current.content === nextContent) return s;
      return {
        ...s,
        files: {
          ...s.files,
          [s.activeFilePath]: {
            ...current,
            content: nextContent,
            updatedAt: Date.now(),
          },
        },
      };
    });
  }, []);

  if (!open) return null;

  const handleImportInput = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setImportError(null);
    const res = await onImportFiles(files);
    if (!res.ok) {
      setImportError(res.error ?? 'Failed to import extension.');
    }
    e.target.value = '';
  };

  const openEditorForRecord = (ext: ExtensionRecord) => {
    setEditorNotice(null);
    setNewFileOpen(false);
    setMetaOpen(false);
    setDocsOpen(false);
    const clonedFiles: Record<string, ExtensionFile> = {};
    for (const [k, f] of Object.entries(ext.files)) {
      clonedFiles[k] = { ...f };
    }
    setEditor({
      mode: 'edit',
      manifest: { ...ext.manifest },
      files: clonedFiles,
      versions: ext.versions.slice(),
      activeFilePath: clonedFiles[ext.manifest.entry]
        ? ext.manifest.entry
        : Object.keys(clonedFiles)[0] ?? 'index.js',
      isActive: ext.status === 'active',
      errorMessage: ext.errorMessage,
    });
  };

  const isExpanded = mobileExpanded || isEditing;

  const asideClasses = isEditing
    ? editorMaximized
      ? 'absolute inset-0 z-30 w-full h-full bg-[#11141c] flex flex-col overflow-hidden'
      : 'absolute inset-0 z-30 md:static md:z-auto w-full md:w-[min(920px,64vw)] lg:w-[min(1060px,68vw)] xl:w-[min(1200px,70vw)] h-full shrink-0 bg-[#11141c] md:border-l border-white/[0.1] flex flex-col overflow-hidden'
    : `w-full md:w-[400px] lg:w-[440px] shrink-0 bg-[#11141c] border-t md:border-t-0 md:border-l border-white/[0.1] flex flex-col overflow-hidden ${
        isExpanded ? 'h-full md:h-full' : 'h-[58dvh] md:h-full'
      }`;

  return (
    <aside
      ref={asideRef}
      aria-label="Extensions Panel"
      data-testid="extensions-drawer"
      style={
        visualViewportHeight !== null && isEditing
          ? { height: `${visualViewportHeight}px`, bottom: 'auto' }
          : undefined
      }
      className={asideClasses}
    >
      {editor ? (
        <div className="flex-1 flex flex-col min-h-0 bg-[#0d1017]">
          {/* Unified Compact Workspace Header */}
          <div className="h-11 px-2.5 border-b border-white/[0.08] bg-[#11141c] flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <button
                type="button"
                onClick={() => {
                  setEditor(null);
                  setEditorMaximized(false);
                }}
                aria-label="Back to extensions list"
                className="min-h-[36px] md:min-h-[30px] px-2 rounded-md text-xs font-medium text-neutral-300 hover:text-white hover:bg-white/[0.06] flex items-center gap-1 shrink-0"
              >
                <ArrowLeft className="w-4 h-4 md:w-3.5 md:h-3.5" />
                <span>Back</span>
              </button>
              <span className="h-4 w-px bg-white/10 shrink-0" aria-hidden="true" />
              <span className="text-xs font-semibold text-white truncate">
                {editor.mode === 'create' ? 'New Extension' : editor.manifest.name}
              </span>
              <span className="hidden sm:inline text-[11px] font-mono-tabular text-neutral-500 shrink-0">
                v{editor.manifest.version}
              </span>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setMetaOpen((v) => !v);
                  setDocsOpen(false);
                }}
                aria-expanded={metaOpen}
                aria-label="Toggle info and versions"
                className={`min-h-[36px] md:min-h-[30px] px-2 rounded-md border text-xs flex items-center gap-1 ${
                  metaOpen
                    ? 'bg-blue-600/20 border-blue-500/45 text-blue-200'
                    : 'bg-[#171c26] hover:bg-[#202736] border-white/10 text-neutral-200'
                }`}
              >
                <Info className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Info</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setDocsOpen((v) => !v);
                  setMetaOpen(false);
                }}
                aria-expanded={docsOpen}
                aria-label="Toggle native Three.js runtime reference"
                className={`min-h-[36px] md:min-h-[30px] px-2 rounded-md border text-xs flex items-center gap-1 ${
                  docsOpen
                    ? 'bg-blue-600/20 border-blue-500/45 text-blue-200'
                    : 'bg-[#171c26] hover:bg-[#202736] border-white/10 text-neutral-200'
                }`}
              >
                <BookOpen className="w-3.5 h-3.5 text-sky-400" />
                <span className="hidden sm:inline">API</span>
              </button>

              <button
                type="button"
                onClick={() => setEditorMaximized((v) => !v)}
                aria-label={editorMaximized ? 'Restore split view' : 'Maximize editor'}
                title={editorMaximized ? 'Restore split view' : 'Maximize editor'}
                className="hidden md:flex min-h-[30px] min-w-[30px] rounded-md bg-[#171c26] hover:bg-[#202736] border border-white/10 text-neutral-300 hover:text-white items-center justify-center"
              >
                {editorMaximized ? (
                  <Minimize2 className="w-3.5 h-3.5" />
                ) : (
                  <Maximize2 className="w-3.5 h-3.5" />
                )}
              </button>

              <button
                type="button"
                onClick={onClose}
                aria-label="Close Extensions panel"
                className="min-h-[36px] min-w-[36px] md:min-h-[30px] md:min-w-[30px] rounded-md text-neutral-400 hover:text-white hover:bg-white/[0.06] flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Compact File Tabs & Actions Strip */}
          <div className="px-2.5 py-1.5 border-b border-white/[0.07] bg-[#0f131b] flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-1.5 overflow-x-auto min-w-0 py-0.5">
              {Object.values(editor.files).map((file) => {
                const selected = file.path === editor.activeFilePath;
                const isEntry = file.path === editor.manifest.entry;
                return (
                  <div
                    key={file.path}
                    className={`shrink-0 flex items-center rounded border text-xs font-mono-tabular ${
                      selected
                        ? 'bg-blue-600/20 border-blue-500/50 text-white'
                        : 'bg-[#151924] border-white/10 text-neutral-300 hover:text-white'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setEditor((s) => (s ? { ...s, activeFilePath: file.path } : s))
                      }
                      className="min-h-[32px] md:min-h-[26px] px-2 flex items-center gap-1.5"
                    >
                      <FileCode2 className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                      <span>{file.path}</span>
                      {isEntry && <span className="text-[10px] text-neutral-400">(entry)</span>}
                    </button>
                    {!isEntry && (
                      <button
                        type="button"
                        aria-label={`Delete file ${file.path}`}
                        onClick={() => {
                          const nextFiles = { ...editor.files };
                          delete nextFiles[file.path];
                          setEditor((s) =>
                            s
                              ? {
                                  ...s,
                                  files: nextFiles,
                                  activeFilePath:
                                    s.activeFilePath === file.path
                                      ? s.manifest.entry
                                      : s.activeFilePath,
                                }
                              : s,
                          );
                        }}
                        className="pr-2 pl-0.5 text-neutral-500 hover:text-red-400"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setNewFileOpen((v) => !v)}
                aria-label="Add file to extension"
                className="min-h-[32px] md:min-h-[26px] px-2 rounded bg-[#161b26] hover:bg-[#1f2636] border border-white/10 text-[11px] text-neutral-200 flex items-center gap-1"
              >
                <FilePlus2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Add File</span>
              </button>
              <label className="min-h-[32px] md:min-h-[26px] px-2 rounded bg-[#161b26] hover:bg-[#1f2636] border border-white/10 text-[11px] text-neutral-200 flex items-center gap-1 cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Import</span>
                <input
                  type="file"
                  multiple
                  onChange={async (e) => {
                    const list = e.target.files;
                    if (!list || list.length === 0) return;
                    const nextFiles = { ...editor.files };
                    const now = Date.now();
                    let lastAdded = editor.activeFilePath;
                    for (const f of Array.from(list)) {
                      const text = await f.text();
                      nextFiles[f.name] = {
                        path: f.name,
                        content: text,
                        kind: inferFileKind(f.name),
                        updatedAt: now,
                      };
                      lastAdded = f.name;
                    }
                    setEditor((s) =>
                      s ? { ...s, files: nextFiles, activeFilePath: lastAdded } : s,
                    );
                    setEditorNotice(`Loaded ${list.length} file(s) into extension.`);
                    e.target.value = '';
                  }}
                  className="sr-only"
                />
              </label>
            </div>
          </div>

          {/* Optional Bounded Drawers (never push or fight editor scroll) */}
          {(metaOpen || docsOpen || newFileOpen || editor.errorMessage || editorNotice) && (
            <div className="px-2.5 pt-2 space-y-2 max-h-[55%] overflow-y-auto shrink-0 border-b border-white/[0.06] pb-2 bg-[#0f131b]">
              {newFileOpen && (
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    autoFocus
                    placeholder="e.g. helpers.js or data.json"
                    value={newFileName}
                    onChange={(e) => setNewFileName(e.target.value)}
                    onFocus={(e) => e.currentTarget.scrollIntoView({ block: 'nearest' })}
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    enterKeyHint="done"
                    className="flex-1 min-h-[38px] md:min-h-[30px] bg-[#090b10] border border-white/15 rounded px-2.5 text-base md:text-xs font-mono-tabular text-white focus:outline-none focus:border-blue-500"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const clean = newFileName.trim().replace(/^\/+/, '');
                      if (!clean) return;
                      if (!editor.files[clean]) {
                        setEditor((s) =>
                          s
                            ? {
                                ...s,
                                activeFilePath: clean,
                                files: {
                                  ...s.files,
                                  [clean]: {
                                    path: clean,
                                    content:
                                      inferFileKind(clean) === 'json'
                                        ? '{\n  \n}\n'
                                        : `// ${clean}\nexport function createPart(THREE) {\n  return new THREE.Group();\n}\n`,
                                    kind: inferFileKind(clean),
                                    updatedAt: Date.now(),
                                  },
                                },
                              }
                            : s,
                        );
                      } else {
                        setEditor((s) => (s ? { ...s, activeFilePath: clean } : s));
                      }
                      setNewFileName('');
                      setNewFileOpen(false);
                    }}
                    className="min-h-[38px] md:min-h-[30px] px-3 rounded bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white"
                  >
                    Create
                  </button>
                </div>
              )}

              {metaOpen && (
                <div className="bg-[#131722] border border-white/[0.08] rounded-md p-2.5 space-y-2">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div>
                      <label htmlFor="ext-name-field" className="block text-[11px] text-neutral-400 mb-1">
                        Name
                      </label>
                      <input
                        id="ext-name-field"
                        type="text"
                        value={editor.manifest.name}
                        onChange={(e) =>
                          setEditor((s) =>
                            s ? { ...s, manifest: { ...s.manifest, name: e.target.value } } : s,
                          )
                        }
                        className="w-full min-h-[38px] md:min-h-[30px] bg-[#090b10] border border-white/10 rounded px-2.5 text-base md:text-xs text-white focus:outline-none focus:border-blue-500"
                      />
                    </div>
                    <div>
                      <label htmlFor="ext-id-field" className="block text-[11px] text-neutral-400 mb-1">
                        Extension ID
                      </label>
                      <input
                        id="ext-id-field"
                        type="text"
                        value={editor.manifest.id}
                        disabled={editor.mode === 'edit'}
                        onChange={(e) =>
                          setEditor((s) =>
                            s ? { ...s, manifest: { ...s.manifest, id: e.target.value } } : s,
                          )
                        }
                        autoComplete="off"
                        autoCorrect="off"
                        autoCapitalize="off"
                        spellCheck={false}
                        className="w-full min-h-[38px] md:min-h-[30px] bg-[#090b10] border border-white/10 rounded px-2.5 text-base md:text-xs font-mono-tabular text-neutral-200 disabled:opacity-50 focus:outline-none focus:border-blue-500"
                      />
                    </div>
                    <div>
                      <label htmlFor="ext-version-field" className="block text-[11px] text-neutral-400 mb-1">
                        Version
                      </label>
                      <input
                        id="ext-version-field"
                        type="text"
                        value={editor.manifest.version}
                        onChange={(e) =>
                          setEditor((s) =>
                            s ? { ...s, manifest: { ...s.manifest, version: e.target.value } } : s,
                          )
                        }
                        autoComplete="off"
                        autoCorrect="off"
                        autoCapitalize="off"
                        spellCheck={false}
                        className="w-full min-h-[38px] md:min-h-[30px] bg-[#090b10] border border-white/10 rounded px-2.5 text-base md:text-xs font-mono-tabular text-neutral-200 focus:outline-none focus:border-blue-500"
                      />
                    </div>
                    <div>
                      <label htmlFor="ext-entry-field" className="block text-[11px] text-neutral-400 mb-1">
                        Entry File
                      </label>
                      <input
                        id="ext-entry-field"
                        type="text"
                        value={editor.manifest.entry}
                        onChange={(e) =>
                          setEditor((s) =>
                            s ? { ...s, manifest: { ...s.manifest, entry: e.target.value } } : s,
                          )
                        }
                        autoComplete="off"
                        autoCorrect="off"
                        autoCapitalize="off"
                        spellCheck={false}
                        className="w-full min-h-[38px] md:min-h-[30px] bg-[#090b10] border border-white/10 rounded px-2.5 text-base md:text-xs font-mono-tabular text-neutral-200 focus:outline-none focus:border-blue-500"
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="ext-desc-field" className="block text-[11px] text-neutral-400 mb-1">
                      Description
                    </label>
                    <input
                      id="ext-desc-field"
                      type="text"
                      value={editor.manifest.description}
                      onChange={(e) =>
                        setEditor((s) =>
                          s ? { ...s, manifest: { ...s.manifest, description: e.target.value } } : s,
                        )
                      }
                      className="w-full min-h-[38px] md:min-h-[30px] bg-[#090b10] border border-white/10 rounded px-2.5 text-base md:text-xs text-neutral-200 focus:outline-none focus:border-blue-500"
                    />
                  </div>

                  {editor.versions.length > 0 && (
                    <div className="pt-1 border-t border-white/[0.06] space-y-1.5">
                      <div className="text-[11px] font-medium text-neutral-300 flex items-center gap-1.5">
                        <History className="w-3.5 h-3.5 text-neutral-400" />
                        <span>Installed Versions</span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {editor.versions.map((ver) => (
                          <button
                            key={ver.version}
                            type="button"
                            onClick={async () => {
                              const res = await onSwitchVersion(editor.manifest.id, ver.version);
                              if (res.ok) {
                                setEditor({
                                  mode: 'edit',
                                  manifest: { ...ver.manifest },
                                  files: structuredClone(ver.files),
                                  versions: editor.versions,
                                  activeFilePath: ver.manifest.entry,
                                  isActive: editor.isActive,
                                });
                                setEditorNotice(`Switched to v${ver.version}`);
                              }
                            }}
                            className={`min-h-[30px] px-2.5 rounded text-xs font-mono-tabular border ${
                              ver.version === editor.manifest.version
                                ? 'bg-blue-600/25 border-blue-500/50 text-blue-200'
                                : 'bg-[#090b10] border-white/10 text-neutral-300 hover:text-white'
                            }`}
                          >
                            v{ver.version}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {docsOpen && (
                <div className="bg-[#131722] border border-white/[0.07] rounded-md px-3 py-2 text-[11px] font-mono-tabular text-neutral-300 space-y-1">
                  <div>
                    <span className="text-violet-400">export function</span>{' '}
                    <span className="text-sky-300">activate</span>(
                    {'{ THREE, scene, camera, renderer, controls, files, onUpdate, onDispose }'})
                  </div>
                  <div className="text-neutral-400">
                    Use standard Three.js (`new THREE.Mesh`, `scene.add`, `THREE.DirectionalLight`, shaders, `InstancedMesh`, etc.) and `import ... from './helper.js'` across files.
                  </div>
                </div>
              )}

              {editor.errorMessage && (
                <div
                  role="alert"
                  data-testid="extension-editor-error"
                  className="bg-red-950/60 border border-red-500/40 rounded-md p-2 text-xs font-mono-tabular text-red-200 flex items-start gap-2"
                >
                  <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                  <span className="break-words">{editor.errorMessage}</span>
                </div>
              )}

              {editorNotice && !editor.errorMessage && (
                <div className="bg-emerald-950/50 border border-emerald-500/35 rounded-md px-2.5 py-1.5 text-xs text-emerald-200">
                  {editorNotice}
                </div>
              )}
            </div>
          )}

          {/* Dedicated Full-Height Virtualized Code Editor Workspace (Single Scroll Owner) */}
          <div className="flex-1 flex flex-col min-h-0 p-2 overflow-hidden">
            <CodeEditor
              testId="extension-code-textarea"
              fileName={editor.activeFilePath}
              kind={editor.files[editor.activeFilePath]?.kind ?? 'js'}
              value={editor.files[editor.activeFilePath]?.content ?? ''}
              onChange={handleCodeChange}
            />
          </div>

          {/* Pinned Footer Save / Run Controls */}
          <div className="px-2.5 py-2 border-t border-white/[0.08] bg-[#11141c] flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setEditorNotice(null);
                const res = await onSaveExtension(
                  editor.manifest,
                  editor.files,
                  editor.mode === 'create',
                  { runAfter: false, saveVersion: true },
                );
                setBusy(false);
                if (!res.ok) {
                  setEditor((s) => (s ? { ...s, errorMessage: res.error } : s));
                } else {
                  setEditor((s) => (s ? { ...s, mode: 'edit', errorMessage: undefined } : s));
                  setEditorNotice(`Saved v${editor.manifest.version}`);
                }
              }}
              className="flex-1 min-h-[42px] md:min-h-[34px] px-3 rounded-md bg-[#1a202e] hover:bg-[#232b3d] border border-white/10 text-xs font-medium text-neutral-100 flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              <Save className="w-4 h-4 md:w-3.5 md:h-3.5" />
              <span>Save</span>
            </button>

            <button
              type="button"
              disabled={busy}
              data-testid="extension-save-run-btn"
              onClick={async () => {
                setBusy(true);
                setEditorNotice(null);
                const res = await onSaveExtension(
                  editor.manifest,
                  editor.files,
                  editor.mode === 'create',
                  { runAfter: true, saveVersion: true },
                );
                setBusy(false);
                if (!res.ok) {
                  setEditor((s) => (s ? { ...s, errorMessage: res.error } : s));
                } else {
                  setEditor(null);
                  setEditorMaximized(false);
                }
              }}
              className="flex-[1.5] min-h-[42px] md:min-h-[34px] px-3 rounded-md bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              <Play className="w-4 h-4 md:w-3.5 md:h-3.5" />
              <span>{editor.isActive ? 'Save & Reload' : 'Save & Run'}</span>
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Extensions List Header */}
          <div className="h-12 px-3 border-b border-white/[0.08] flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="text-sm font-semibold text-white truncate">Extensions</h2>
              <span className="text-[11px] font-mono-tabular text-neutral-400">
                {extensions.filter((e) => e.status === 'active').length}/{extensions.length} active
              </span>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setMobileExpanded((v) => !v)}
                aria-label={mobileExpanded ? 'Collapse extensions panel' : 'Expand extensions panel'}
                className="md:hidden min-h-[44px] min-w-[44px] rounded-md text-neutral-400 hover:text-white hover:bg-white/[0.06] flex items-center justify-center"
              >
                {mobileExpanded ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
              </button>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close Extensions panel"
                className="min-h-[44px] min-w-[44px] md:min-h-[32px] md:min-w-[32px] rounded-md text-neutral-400 hover:text-white hover:bg-white/[0.06] flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-3">
            {/* Create & Import Bar */}
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                data-testid="new-extension-btn"
                onClick={() => setEditor(createDraftExtension())}
                className="min-h-[44px] md:min-h-[36px] px-2.5 rounded-md bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white flex items-center justify-center gap-1.5"
              >
                <Plus className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" />
                <span className="truncate">New</span>
              </button>

              <label className="min-h-[44px] md:min-h-[36px] px-2.5 rounded-md bg-[#1a202c] hover:bg-[#232b3b] border border-white/10 text-xs font-medium text-neutral-100 flex items-center justify-center gap-1.5 cursor-pointer">
                <FileUp className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" />
                <span className="truncate">Import</span>
                <input
                  type="file"
                  accept=".js,.mjs,.json"
                  multiple
                  onChange={handleImportInput}
                  className="sr-only"
                />
              </label>

              <label className="min-h-[44px] md:min-h-[36px] px-2.5 rounded-md bg-[#1a202c] hover:bg-[#232b3b] border border-white/10 text-xs font-medium text-neutral-100 flex items-center justify-center gap-1.5 cursor-pointer">
                <FolderUp className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" />
                <span className="truncate">Folder</span>
                <input
                  ref={folderInputRef}
                  type="file"
                  multiple
                  onChange={handleImportInput}
                  className="sr-only"
                />
              </label>
            </div>

            {importError && (
              <div
                role="alert"
                className="bg-red-950/60 border border-red-500/40 rounded-md p-2.5 text-xs text-red-200 flex items-start justify-between gap-2"
              >
                <div className="flex items-start gap-2 min-w-0">
                  <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                  <span className="break-words">{importError}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setImportError(null)}
                  aria-label="Dismiss import error"
                  className="text-red-300 hover:text-white shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {extensions.length === 0 ? (
              <div className="bg-[#161a23] border border-white/[0.07] rounded-lg p-4 text-center space-y-2">
                <p className="text-xs text-neutral-300 leading-relaxed">
                  No extensions installed. Create a new Three.js extension or import `.js` / folder / `.novera-ext.json` files from your device.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {extensions.map((ext) => {
                  const isActive = ext.status === 'active';
                  return (
                    <div
                      key={ext.manifest.id}
                      data-extension-id={ext.manifest.id}
                      className="bg-[#161a23] border border-white/[0.08] rounded-lg p-3 space-y-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 ${
                                ext.status === 'active'
                                  ? 'bg-emerald-400'
                                  : ext.status === 'error'
                                    ? 'bg-red-400'
                                    : 'bg-neutral-500'
                              }`}
                            />
                            <h3 className="text-xs font-semibold text-white truncate">
                              {ext.manifest.name}
                            </h3>
                          </div>
                          <p className="text-[11px] font-mono-tabular text-neutral-500 truncate mt-0.5">
                            {ext.manifest.id} · {Object.keys(ext.files).length} file(s)
                          </p>
                        </div>

                        <button
                          type="button"
                          onClick={() =>
                            isActive ? onDisable(ext.manifest.id) : onActivate(ext.manifest.id)
                          }
                          aria-pressed={isActive}
                          className={`min-h-[40px] md:min-h-[30px] px-2.5 rounded-md text-xs font-semibold flex items-center gap-1 shrink-0 ${
                            isActive
                              ? 'bg-emerald-600/20 text-emerald-300 border border-emerald-500/35 hover:bg-emerald-600/30'
                              : 'bg-[#222836] text-neutral-200 border border-white/10 hover:bg-blue-600 hover:text-white'
                          }`}
                        >
                          <Power className="w-3.5 h-3.5" />
                          <span>{isActive ? 'Active' : 'Activate'}</span>
                        </button>
                      </div>

                      {ext.manifest.description && (
                        <p className="text-xs text-neutral-400 leading-snug">
                          {ext.manifest.description}
                        </p>
                      )}

                      {ext.versions.length > 0 && (
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="text-neutral-500">Version</span>
                          <select
                            aria-label={`Select version for ${ext.manifest.name}`}
                            value={ext.manifest.version}
                            onChange={(e) => onSwitchVersion(ext.manifest.id, e.target.value)}
                            className="min-h-[34px] md:min-h-[26px] bg-[#0e1118] border border-white/10 rounded px-2 font-mono-tabular text-neutral-200 text-xs focus:outline-none"
                          >
                            {ext.versions.map((v) => (
                              <option key={v.version} value={v.version}>
                                v{v.version}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      {ext.errorMessage && (
                        <div
                          role="alert"
                          className="bg-red-950/60 border border-red-500/35 rounded p-2 text-[11px] font-mono-tabular text-red-200 flex items-start gap-1.5"
                        >
                          <AlertCircle className="w-3.5 h-3.5 text-red-400 shrink-0 mt-0.5" />
                          <span className="break-words">{ext.errorMessage}</span>
                        </div>
                      )}

                      <div className="flex items-center gap-1.5 pt-0.5">
                        <button
                          type="button"
                          onClick={() => openEditorForRecord(ext)}
                          className="flex-1 min-h-[40px] md:min-h-[30px] px-2.5 rounded bg-[#10131b] hover:bg-[#1b2130] border border-white/[0.08] text-xs text-neutral-200 flex items-center justify-center gap-1.5"
                        >
                          <Code2 className="w-3.5 h-3.5 text-sky-400" />
                          <span>Files &amp; Code</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => onReload(ext.manifest.id)}
                          title="Reload extension"
                          aria-label={`Reload ${ext.manifest.name}`}
                          className="min-h-[40px] min-w-[40px] md:min-h-[30px] md:min-w-[30px] rounded bg-[#10131b] hover:bg-[#1b2130] border border-white/[0.08] text-neutral-300 hover:text-white flex items-center justify-center"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={() => onExportExtension(ext.manifest.id)}
                          title="Export extension"
                          aria-label={`Export ${ext.manifest.name}`}
                          className="min-h-[40px] min-w-[40px] md:min-h-[30px] md:min-w-[30px] rounded bg-[#10131b] hover:bg-[#1b2130] border border-white/[0.08] text-neutral-300 hover:text-white flex items-center justify-center"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={() => onRemove(ext.manifest.id)}
                          title="Remove extension"
                          aria-label={`Remove ${ext.manifest.name}`}
                          className="min-h-[40px] min-w-[40px] md:min-h-[30px] md:min-w-[30px] rounded bg-[#10131b] hover:bg-red-950/60 border border-white/[0.08] text-neutral-400 hover:text-red-300 flex items-center justify-center"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}
    </aside>
  );
}
