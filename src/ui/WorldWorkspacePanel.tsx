import {
  AlertCircle,
  ArrowLeft,
  Blocks,
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  FileJson,
  FilePlus2,
  FileText,
  FileUp,
  Flag,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderUp,
  Image as ImageIcon,
  Maximize2,
  Minimize2,
  Pencil,
  Play,
  Power,
  RefreshCw,
  Save,
  Square,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ProjectExtensionState,
  WorldWorkspaceData,
  WorldWorkspaceEntry,
} from '../core/types';
import type { ExtensionFileKind, ExtensionRecord } from '../extensions/ExtensionTypes';
import type { WorldRuntimeState } from '../world/WorldRunner';
import {
  buildWorkspaceTree,
  classifyWorkspaceFile,
  createWorkspaceFile,
  createWorkspaceFolder,
  deleteWorkspaceEntry,
  formatBytes,
  getEntryCandidateFiles,
  isCodeEditableEntry,
  isJavaScriptEntryCandidate,
  isTextImportableFile,
  renameWorkspaceEntry,
  setWorkspaceEntryFile,
  updateWorkspaceFileContent,
  type WorkspaceTreeNode,
} from '../world/workspaceLogic';
import { CodeEditor } from './CodeEditor';

interface WorldWorkspacePanelProps {
  open: boolean;
  onClose: () => void;
  workspace: WorldWorkspaceData;
  worldRuntime: WorldRuntimeState;
  onUpdateWorkspace: (next: WorldWorkspaceData, options?: { runAfter?: boolean }) => void;
  onRunWorld: () => Promise<{ ok: boolean; error?: string }>;
  onStopWorld: () => Promise<void>;
  connectedExtensions: ProjectExtensionState[];
  installedExtensions: ExtensionRecord[];
  onConnectExtension: (id: string, enableAfter: boolean) => Promise<{ ok: boolean; error?: string }>;
  onToggleConnectedExtension: (id: string, enable: boolean) => Promise<void>;
  onDisconnectExtension: (id: string) => Promise<void>;
  onSwitchConnectedVersion: (id: string, version: string) => Promise<{ ok: boolean; error?: string }>;
  onOpenExtensionsLibrary: () => void;
}

function inferEditorKind(path: string): ExtensionFileKind {
  const lower = path.toLowerCase();
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return 'js';
  if (lower.endsWith('.json')) return 'json';
  return 'text';
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error(`Failed to read "${file.name}".`));
    reader.readAsDataURL(file);
  });
}

function FileIcon({ entry }: { entry: WorldWorkspaceEntry }) {
  const cat = classifyWorkspaceFile(entry.path, entry.encoding, entry.mimeType);
  if (cat === 'js') return <FileCode2 className="w-3.5 h-3.5 text-sky-400 shrink-0" />;
  if (cat === 'json') return <FileJson className="w-3.5 h-3.5 text-amber-300 shrink-0" />;
  if (cat === 'image') return <ImageIcon className="w-3.5 h-3.5 text-emerald-400 shrink-0" />;
  if (cat === 'model') return <Box className="w-3.5 h-3.5 text-purple-400 shrink-0" />;
  return <FileText className="w-3.5 h-3.5 text-neutral-400 shrink-0" />;
}

export function WorldWorkspacePanel(props: WorldWorkspacePanelProps) {
  const {
    open,
    onClose,
    workspace,
    worldRuntime,
    onUpdateWorkspace,
    onRunWorld,
    onStopWorld,
    connectedExtensions,
    installedExtensions,
    onConnectExtension,
    onToggleConnectedExtension,
    onDisconnectExtension,
    onSwitchConnectedVersion,
    onOpenExtensionsLibrary,
  } = props;

  const [activeTab, setActiveTab] = useState<'files' | 'extensions'>('files');
  const [mobileExpanded, setMobileExpanded] = useState(false);
  const [editorMaximized, setEditorMaximized] = useState(false);
  const [visualViewportHeight, setVisualViewportHeight] = useState<number | null>(null);

  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() => new Set());
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);

  const [createMode, setCreateMode] = useState<'file' | 'folder' | null>(null);
  const [createInput, setCreateInput] = useState('');
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);

  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [confirmDeletePath, setConfirmDeletePath] = useState<string | null>(null);

  const [openedFilePath, setOpenedFilePath] = useState<string | null>(null);
  const [draftContent, setDraftContent] = useState('');
  const [editorDirty, setEditorDirty] = useState(false);
  const [editorNotice, setEditorNotice] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);
  const [busy, setBusy] = useState(false);

  const asideRef = useRef<HTMLElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (folderInputRef.current) {
      folderInputRef.current.setAttribute('webkitdirectory', '');
      folderInputRef.current.setAttribute('directory', '');
    }
  }, [open, activeTab, openedFilePath]);

  const openedEntry = openedFilePath ? workspace.entries[openedFilePath] ?? null : null;

  const isEditingFile = openedEntry !== null;
  const isTypingInTree = createMode !== null || renamingPath !== null;

  // Keep opened file valid if workspace reloads/switches projects
  useEffect(() => {
    if (openedFilePath && !workspace.entries[openedFilePath]) {
      setOpenedFilePath(null);
      setEditorDirty(false);
      setEditorMaximized(false);
    }
  }, [openedFilePath, workspace.entries]);

  // Mobile soft keyboard viewport height adjustment (for both file tree inputs and code editor)
  useEffect(() => {
    if (!open || typeof window === 'undefined' || !window.visualViewport) {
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
  }, [open, isEditingFile]);

  const treeNodes = useMemo(() => buildWorkspaceTree(workspace.entries), [workspace.entries]);
  const entryCandidates = useMemo(() => getEntryCandidateFiles(workspace), [workspace]);

  const installedById = useMemo(() => {
    const map = new Map<string, ExtensionRecord>();
    for (const ext of installedExtensions) map.set(ext.manifest.id, ext);
    return map;
  }, [installedExtensions]);

  const connectedIdSet = useMemo(
    () => new Set(connectedExtensions.map((c) => c.id)),
    [connectedExtensions],
  );

  const availableExtensions = useMemo(
    () => installedExtensions.filter((e) => !connectedIdSet.has(e.manifest.id)),
    [installedExtensions, connectedIdSet],
  );

  const openFile = useCallback((entry: WorldWorkspaceEntry) => {
    if (entry.type !== 'file') return;
    setOpenedFilePath(entry.path);
    setDraftContent(entry.content ?? '');
    setEditorDirty(false);
    setEditorNotice(null);
    setWorkspaceError(null);
    setCopiedPath(false);
  }, []);

  const handleCodeChange = useCallback((next: string) => {
    setDraftContent(next);
    setEditorDirty(true);
    setEditorNotice(null);
  }, []);

  const handleSaveOpenedFile = (runAfter: boolean) => {
    if (!openedEntry) return;
    const nextWs = updateWorkspaceFileContent(workspace, openedEntry.path, draftContent);
    setEditorDirty(false);
    setEditorNotice(runAfter ? null : 'Saved');
    onUpdateWorkspace(nextWs, { runAfter });
  };

  if (!open) return null;

  const isWorldLoading = busy || worldRuntime.status === 'loading';
  const fileCount = Object.values(workspace.entries).filter((e) => e.type === 'file').length;
  const mobileKeyboardPinned = visualViewportHeight !== null;

  const asideClasses = isEditingFile
    ? editorMaximized
      ? 'absolute inset-0 z-30 w-full h-full bg-[#11141c] flex flex-col overflow-hidden'
      : 'absolute inset-0 z-30 md:static md:z-auto w-full md:w-[min(920px,64vw)] lg:w-[min(1060px,68vw)] xl:w-[min(1200px,70vw)] h-full shrink-0 bg-[#11141c] md:border-l border-white/[0.1] flex flex-col overflow-hidden'
    : mobileKeyboardPinned
      ? 'absolute inset-x-0 top-0 z-30 md:static md:z-auto w-full md:w-[400px] lg:w-[440px] shrink-0 bg-[#11141c] border-t md:border-t-0 md:border-l border-white/[0.1] flex flex-col overflow-hidden'
      : `w-full md:w-[400px] lg:w-[440px] shrink-0 bg-[#11141c] border-t md:border-t-0 md:border-l border-white/[0.1] flex flex-col overflow-hidden ${
          mobileExpanded || isTypingInTree ? 'h-full md:h-full' : 'h-[60dvh] md:h-full'
        }`;

  const handleSubmitCreate = (e: React.FormEvent) => {
    e.preventDefault();
    setWorkspaceError(null);
    const trimmed = createInput.trim();
    if (!trimmed) {
      setWorkspaceError(
        createMode === 'folder' ? 'Enter a folder name.' : 'Enter a file name.',
      );
      return;
    }
    const targetPath =
      selectedFolder && !trimmed.includes('/') ? `${selectedFolder}/${trimmed}` : trimmed;

    if (createMode === 'folder') {
      const res = createWorkspaceFolder(workspace, targetPath);
      if (!res.ok) {
        setWorkspaceError(res.error);
        return;
      }
      setExpandedFolders((prev) => {
        const next = new Set(prev);
        const parts = res.path.split('/');
        for (let i = 1; i <= parts.length; i++) {
          next.add(parts.slice(0, i).join('/'));
        }
        return next;
      });
      onUpdateWorkspace(res.workspace);
      setCreateMode(null);
      setCreateInput('');
      return;
    }

    const res = createWorkspaceFile(workspace, targetPath);
    if (!res.ok) {
      setWorkspaceError(res.error);
      return;
    }
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      const parts = res.path.split('/');
      for (let i = 1; i < parts.length; i++) {
        next.add(parts.slice(0, i).join('/'));
      }
      return next;
    });
    onUpdateWorkspace(res.workspace);
    setCreateMode(null);
    setCreateInput('');

    const createdEntry = res.workspace.entries[res.path];
    if (createdEntry && isCodeEditableEntry(createdEntry)) {
      openFile(createdEntry);
    }
  };

  const handleCommitRename = (oldPath: string) => {
    setWorkspaceError(null);
    const trimmed = renameValue.trim();
    if (!trimmed) {
      setRenamingPath(null);
      return;
    }
    const parentSlash = oldPath.lastIndexOf('/');
    const targetNewPath =
      trimmed.includes('/') || parentSlash === -1
        ? trimmed
        : `${oldPath.slice(0, parentSlash)}/${trimmed}`;

    const res = renameWorkspaceEntry(workspace, oldPath, targetNewPath);
    if (!res.ok) {
      setWorkspaceError(res.error);
      return;
    }
    if (selectedFolder === oldPath) {
      setSelectedFolder(res.newPath);
    }
    onUpdateWorkspace(res.workspace);
    setRenamingPath(null);
  };

  const handleImportWorkspaceFiles = async (
    fileList: FileList | null,
    preserveRelativePath: boolean,
  ) => {
    if (!fileList || fileList.length === 0) return;
    setWorkspaceError(null);
    let nextWs = workspace;
    let firstError: string | null = null;

    for (const file of Array.from(fileList)) {
      const rawRel =
        preserveRelativePath && file.webkitRelativePath
          ? file.webkitRelativePath
          : file.name;
      const targetPath =
        selectedFolder && !preserveRelativePath
          ? `${selectedFolder}/${rawRel}`
          : rawRel;

      try {
        const isText = isTextImportableFile(file.name, file.type);
        const content = isText ? await file.text() : await readFileAsDataUrl(file);
        const res = createWorkspaceFile(nextWs, targetPath, {
          content,
          encoding: isText ? 'text' : 'dataUrl',
          mimeType: file.type || undefined,
          size: file.size,
          overwrite: true,
        });
        if (res.ok) {
          nextWs = res.workspace;
        } else if (!firstError) {
          firstError = res.error;
        }
      } catch (err) {
        if (!firstError) {
          firstError = err instanceof Error ? err.message : `Failed importing "${file.name}".`;
        }
      }
    }

    if (firstError) {
      setWorkspaceError(firstError);
    }
    onUpdateWorkspace(nextWs);
  };

  const renderTreeNodes = (nodes: WorkspaceTreeNode[], depth = 0) =>
    nodes.map((node) => {
      const { entry, name, children } = node;
      const isFolder = entry.type === 'folder';
      const isExpanded = expandedFolders.has(entry.path);
      const isSelectedFolder = isFolder && selectedFolder === entry.path;
      const isEntry = workspace.entryFile === entry.path;
      const isRenaming = renamingPath === entry.path;
      const isConfirmDelete = confirmDeletePath === entry.path;
      const hasChildren = children.length > 0;

      return (
        <div key={entry.path}>
          <div
            style={{ paddingLeft: `${8 + depth * 14}px` }}
            className={`group flex items-center justify-between gap-1.5 pr-1.5 min-h-[38px] rounded-md text-xs transition-colors ${
              isSelectedFolder
                ? 'bg-blue-600/15 border border-blue-500/35'
                : 'hover:bg-white/[0.04] border border-transparent'
            }`}
          >
            {isRenaming ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleCommitRename(entry.path);
                }}
                className="flex-1 flex items-center gap-1 py-1 min-w-0"
              >
                <input
                  type="text"
                  autoFocus
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                  onFocus={(e) => e.currentTarget.scrollIntoView({ block: 'nearest' })}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setRenamingPath(null);
                  }}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  enterKeyHint="done"
                  aria-label={`New name for ${entry.path}`}
                  className="flex-1 min-w-0 min-h-[36px] md:min-h-[30px] bg-[#090b10] border border-blue-500/50 rounded px-2 text-base md:text-xs text-white font-mono-tabular focus:outline-none"
                />
                <button
                  type="submit"
                  aria-label="Confirm rename"
                  className="min-h-[30px] min-w-[30px] rounded bg-blue-600 hover:bg-blue-500 text-white flex items-center justify-center shrink-0"
                >
                  <Check className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setRenamingPath(null)}
                  aria-label="Cancel rename"
                  className="min-h-[30px] min-w-[30px] rounded bg-[#181d28] text-neutral-300 flex items-center justify-center shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </form>
            ) : (
              <>
                <button
                  type="button"
                  aria-expanded={isFolder ? isExpanded : undefined}
                  onClick={() => {
                    setConfirmDeletePath(null);
                    if (isFolder) {
                      setExpandedFolders((prev) => {
                        const next = new Set(prev);
                        if (next.has(entry.path)) next.delete(entry.path);
                        else next.add(entry.path);
                        return next;
                      });
                      setSelectedFolder((prev) => (prev === entry.path ? null : entry.path));
                    } else {
                      openFile(entry);
                    }
                  }}
                  className="flex-1 flex items-center gap-1.5 py-1.5 text-left min-w-0"
                >
                  {isFolder ? (
                    <>
                      {isExpanded ? (
                        <ChevronDown className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
                      )}
                      {isExpanded ? (
                        <FolderOpen className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                      ) : (
                        <Folder className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                      )}
                    </>
                  ) : (
                    <>
                      <span className="w-3.5 shrink-0" aria-hidden="true" />
                      <FileIcon entry={entry} />
                    </>
                  )}
                  <span className="truncate font-mono-tabular text-neutral-100">{name}</span>
                  {isEntry && (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-[10px] font-medium text-emerald-300 shrink-0">
                      Entry
                    </span>
                  )}
                  {!isFolder && entry.encoding === 'dataUrl' && entry.size !== undefined && (
                    <span className="text-[10px] font-mono-tabular text-neutral-500 shrink-0">
                      {formatBytes(entry.size)}
                    </span>
                  )}
                </button>

                <div className="flex items-center gap-0.5 shrink-0">
                  {isConfirmDelete ? (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          onUpdateWorkspace(deleteWorkspaceEntry(workspace, entry.path));
                          if (selectedFolder === entry.path) setSelectedFolder(null);
                          setConfirmDeletePath(null);
                        }}
                        className="min-h-[28px] px-2 rounded bg-red-600 hover:bg-red-500 text-[11px] font-semibold text-white"
                      >
                        Delete
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeletePath(null)}
                        className="min-h-[28px] px-1.5 rounded bg-[#1b202c] text-[11px] text-neutral-300"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <>
                      {!isFolder && isJavaScriptEntryCandidate(entry.path) && !isEntry && (
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateWorkspace(setWorkspaceEntryFile(workspace, entry.path))
                          }
                          aria-label={`Set ${entry.path} as entry file`}
                          title="Set as World Entry file"
                          className="min-h-[32px] min-w-[32px] rounded text-neutral-400 hover:text-emerald-300 hover:bg-white/[0.06] flex items-center justify-center"
                        >
                          <Flag className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDeletePath(null);
                          setRenamingPath(entry.path);
                          setRenameValue(name);
                        }}
                        aria-label={`Rename ${entry.path}`}
                        title="Rename (include / to move)"
                        className="min-h-[32px] min-w-[32px] rounded text-neutral-400 hover:text-white hover:bg-white/[0.06] flex items-center justify-center"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (isFolder && hasChildren) {
                            setConfirmDeletePath(entry.path);
                          } else {
                            onUpdateWorkspace(deleteWorkspaceEntry(workspace, entry.path));
                            if (selectedFolder === entry.path) setSelectedFolder(null);
                          }
                        }}
                        aria-label={`Delete ${entry.path}`}
                        title="Delete"
                        className="min-h-[32px] min-w-[32px] rounded text-neutral-400 hover:text-red-400 hover:bg-white/[0.06] flex items-center justify-center"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </>
            )}
          </div>

          {isFolder && isExpanded && hasChildren && (
            <div>{renderTreeNodes(children, depth + 1)}</div>
          )}
        </div>
      );
    });

  return (
    <aside
      ref={asideRef}
      aria-label="World Workspace Panel"
      data-testid="world-drawer"
      style={
        visualViewportHeight !== null
          ? { height: `${visualViewportHeight}px`, bottom: 'auto' }
          : undefined
      }
      className={asideClasses}
    >
      {isEditingFile && openedEntry ? (
        <div className="flex-1 flex flex-col min-h-0 bg-[#0d1017]">
          {/* Editor Header */}
          <div className="h-11 px-2.5 border-b border-white/[0.08] bg-[#11141c] flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <button
                type="button"
                onClick={() => {
                  setOpenedFilePath(null);
                  setEditorMaximized(false);
                }}
                aria-label="Back to world workspace"
                className="min-h-[36px] md:min-h-[30px] px-2 rounded-md text-xs font-medium text-neutral-300 hover:text-white hover:bg-white/[0.06] flex items-center gap-1 shrink-0"
              >
                <ArrowLeft className="w-4 h-4 md:w-3.5 md:h-3.5" />
                <span>Back</span>
              </button>
              <span className="h-4 w-px bg-white/10 shrink-0" aria-hidden="true" />
              <span className="text-xs font-mono-tabular font-semibold text-white truncate">
                {openedEntry.path}
              </span>
              {editorDirty && (
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" title="Unsaved" />
              )}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {isJavaScriptEntryCandidate(openedEntry.path) &&
                (workspace.entryFile === openedEntry.path ? (
                  <span className="px-2 py-1 rounded bg-emerald-500/15 border border-emerald-500/35 text-[11px] font-medium text-emerald-300 shrink-0">
                    Entry
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateWorkspace(setWorkspaceEntryFile(workspace, openedEntry.path))
                    }
                    className="min-h-[34px] md:min-h-[30px] px-2 rounded-md bg-[#171c26] hover:bg-[#202736] border border-white/10 text-xs text-neutral-200 flex items-center gap-1 shrink-0"
                  >
                    <Flag className="w-3 h-3 text-emerald-400" />
                    <span className="hidden sm:inline">Set Entry</span>
                  </button>
                ))}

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
                aria-label="Close World panel"
                className="min-h-[36px] min-w-[36px] md:min-h-[30px] md:min-w-[30px] rounded-md text-neutral-400 hover:text-white hover:bg-white/[0.06] flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {worldRuntime.errorMessage && (
            <div
              role="alert"
              data-testid="world-runtime-error"
              className="mx-2.5 mt-2 bg-red-950/60 border border-red-500/40 rounded-md p-2 text-xs font-mono-tabular text-red-200 flex items-start gap-2 shrink-0"
            >
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <span className="break-words">{worldRuntime.errorMessage}</span>
            </div>
          )}

          {editorNotice && !worldRuntime.errorMessage && (
            <div className="mx-2.5 mt-2 bg-emerald-950/50 border border-emerald-500/35 rounded-md px-2.5 py-1.5 text-xs text-emerald-200 shrink-0">
              {editorNotice}
            </div>
          )}

          {isCodeEditableEntry(openedEntry) ? (
            <>
              <div className="flex-1 flex flex-col min-h-0 p-2 overflow-hidden">
                <CodeEditor
                  testId="world-code-textarea"
                  fileName={openedEntry.path}
                  kind={inferEditorKind(openedEntry.path)}
                  value={draftContent}
                  onChange={handleCodeChange}
                />
              </div>

              <div className="px-2.5 py-2 border-t border-white/[0.08] bg-[#11141c] flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  data-testid="world-file-save-btn"
                  onClick={() => handleSaveOpenedFile(false)}
                  className="flex-1 min-h-[42px] md:min-h-[34px] px-3 rounded-md bg-[#1a202e] hover:bg-[#232b3d] border border-white/10 text-xs font-medium text-neutral-100 flex items-center justify-center gap-1.5"
                >
                  <Save className="w-4 h-4 md:w-3.5 md:h-3.5" />
                  <span>Save</span>
                </button>

                <button
                  type="button"
                  data-testid="world-file-save-run-btn"
                  disabled={
                    isWorldLoading ||
                    (!workspace.entryFile && !isJavaScriptEntryCandidate(openedEntry.path))
                  }
                  onClick={() => {
                    if (isWorldLoading) return;
                    let nextWs = updateWorkspaceFileContent(
                      workspace,
                      openedEntry.path,
                      draftContent,
                    );
                    if (!nextWs.entryFile && isJavaScriptEntryCandidate(openedEntry.path)) {
                      nextWs = setWorkspaceEntryFile(nextWs, openedEntry.path);
                    }
                    setEditorDirty(false);
                    setEditorNotice(null);
                    onUpdateWorkspace(nextWs, { runAfter: true });
                  }}
                  className="flex-[1.5] min-h-[42px] md:min-h-[34px] px-3 rounded-md bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white flex items-center justify-center gap-1.5 disabled:opacity-45"
                >
                  <Play className="w-4 h-4 md:w-3.5 md:h-3.5" />
                  <span>
                    {isWorldLoading
                      ? 'Loading...'
                      : worldRuntime.status === 'running'
                        ? 'Save & Reload World'
                        : 'Save & Run World'}
                  </span>
                </button>
              </div>
            </>
          ) : (
            /* Lightweight Image / 3D Model / Binary Asset Preview */
            <div className="flex-1 overflow-y-auto p-4 flex flex-col items-center justify-center gap-4">
              {classifyWorkspaceFile(openedEntry.path, openedEntry.encoding, openedEntry.mimeType) ===
                'image' && openedEntry.content ? (
                <div className="max-w-full rounded-lg border border-white/10 bg-[#090b10] p-3 flex items-center justify-center">
                  <img
                    src={openedEntry.content}
                    alt={openedEntry.path}
                    className="max-h-[46dvh] max-w-full object-contain rounded"
                  />
                </div>
              ) : (
                <div className="w-14 h-14 rounded-xl bg-purple-500/10 border border-purple-500/30 flex items-center justify-center">
                  <Box className="w-7 h-7 text-purple-300" />
                </div>
              )}

              <div className="w-full max-w-md bg-[#121620] border border-white/[0.08] rounded-md p-3 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-neutral-400">Workspace Path</span>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(`./${openedEntry.path}`).catch(() => {});
                      setCopiedPath(true);
                      setTimeout(() => setCopiedPath(false), 1500);
                    }}
                    className="px-2 py-1 rounded bg-[#1a202e] hover:bg-[#232b3d] border border-white/10 text-[11px] font-mono-tabular text-neutral-200 flex items-center gap-1"
                  >
                    <Copy className="w-3 h-3" />
                    <span>{copiedPath ? 'Copied' : `./${openedEntry.path}`}</span>
                  </button>
                </div>
                <div className="flex items-center justify-between gap-2 text-neutral-400">
                  <span>Size</span>
                  <span className="font-mono-tabular text-neutral-200">
                    {formatBytes(openedEntry.size)}
                  </span>
                </div>
                <p className="text-[11px] text-neutral-400 pt-1 border-t border-white/[0.06] leading-relaxed">
                  Load from world scripts with standard Three.js loaders using{' '}
                  <code className="text-neutral-200 font-mono-tabular">
                    {`'./${openedEntry.path}'`}
                  </code>{' '}
                  or{' '}
                  <code className="text-neutral-200 font-mono-tabular">
                    {`files['${openedEntry.path}']`}
                  </code>
                  .
                </p>
              </div>
            </div>
          )}
        </div>
      ) : (
        <>
          {/* World Header */}
          <div className="h-12 px-3 border-b border-white/[0.08] flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="text-sm font-semibold text-white truncate">World Workspace</h2>
              <span className="text-[11px] font-mono-tabular text-neutral-400 shrink-0">
                {fileCount} {fileCount === 1 ? 'file' : 'files'}
              </span>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setMobileExpanded((v) => !v)}
                aria-label={mobileExpanded ? 'Collapse world panel' : 'Expand world panel'}
                className="md:hidden min-h-[40px] min-w-[40px] rounded-md text-neutral-400 hover:text-white hover:bg-white/[0.06] flex items-center justify-center"
              >
                {mobileExpanded ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
              </button>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close World panel"
                className="min-h-[40px] min-w-[40px] md:min-h-[32px] md:min-w-[32px] rounded-md text-neutral-400 hover:text-white hover:bg-white/[0.06] flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Entry Point & Run Strip */}
          <div className="px-3 py-2 border-b border-white/[0.07] bg-[#0e1118] space-y-2 shrink-0">
            <div className="flex items-center gap-1.5">
              <label htmlFor="world-entry-select" className="text-[11px] text-neutral-400 shrink-0">
                Entry
              </label>
              <select
                id="world-entry-select"
                aria-label="World entry file"
                data-testid="world-entry-select"
                value={workspace.entryFile ?? ''}
                onChange={(e) => {
                  const val = e.target.value || null;
                  onUpdateWorkspace(setWorkspaceEntryFile(workspace, val));
                }}
                className="flex-1 min-w-0 min-h-[34px] md:min-h-[30px] bg-[#090b10] border border-white/12 rounded px-2 text-xs font-mono-tabular text-neutral-100 focus:outline-none focus:border-blue-500"
              >
                <option value="">
                  {entryCandidates.length === 0 ? 'No .js entry file yet' : 'Select entry file...'}
                </option>
                {entryCandidates.map((path) => (
                  <option key={path} value={path}>
                    {path}
                  </option>
                ))}
              </select>

              <button
                type="button"
                data-testid="world-run-btn"
                disabled={!workspace.entryFile || isWorldLoading}
                onClick={async () => {
                  if (isWorldLoading) return;
                  setBusy(true);
                  try {
                    await onRunWorld();
                  } finally {
                    setBusy(false);
                  }
                }}
                className="min-h-[34px] md:min-h-[30px] px-2.5 rounded bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-xs font-semibold text-white flex items-center gap-1 shrink-0"
              >
                {isWorldLoading ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Loading</span>
                  </>
                ) : worldRuntime.status === 'running' ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Reload</span>
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5" />
                    <span>Run</span>
                  </>
                )}
              </button>

              {(worldRuntime.status === 'running' || worldRuntime.status === 'loading') && (
                <button
                  type="button"
                  data-testid="world-stop-btn"
                  onClick={() => void onStopWorld()}
                  aria-label="Stop world entry script"
                  title="Stop world entry script"
                  className="min-h-[34px] min-w-[34px] md:min-h-[30px] md:min-w-[30px] rounded bg-[#1b202d] hover:bg-red-600/80 border border-white/10 text-neutral-200 hover:text-white flex items-center justify-center shrink-0"
                >
                  <Square className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {worldRuntime.loadingStage && !worldRuntime.errorMessage && (
              <div
                data-testid="world-loading-status"
                className="bg-blue-950/40 border border-blue-500/30 rounded px-2 py-1 text-[11px] font-mono-tabular text-blue-200 flex items-center justify-between gap-2"
              >
                <span className="truncate">{worldRuntime.loadingStage}</span>
                {worldRuntime.currentAsset && (
                  <span className="text-[10px] text-blue-300/80 truncate max-w-[140px]">
                    {worldRuntime.currentAsset}
                  </span>
                )}
              </div>
            )}

            {worldRuntime.errorMessage && (
              <div
                role="alert"
                data-testid="world-runtime-error"
                className="bg-red-950/60 border border-red-500/40 rounded px-2 py-1.5 text-[11px] font-mono-tabular text-red-200 flex items-start gap-1.5"
              >
                <AlertCircle className="w-3.5 h-3.5 text-red-400 shrink-0 mt-0.5" />
                <span className="break-words">{worldRuntime.errorMessage}</span>
              </div>
            )}
          </div>

          {/* Sub-Tabs: Files | Connected Extensions */}
          <div className="px-3 pt-2 border-b border-white/[0.07] flex items-center gap-1 shrink-0">
            <button
              type="button"
              data-testid="world-tab-files"
              onClick={() => setActiveTab('files')}
              className={`px-3 py-1.5 text-xs font-medium rounded-t-md border-b-2 transition-colors ${
                activeTab === 'files'
                  ? 'border-blue-500 text-white bg-white/[0.04]'
                  : 'border-transparent text-neutral-400 hover:text-neutral-200'
              }`}
            >
              Files
            </button>
            <button
              type="button"
              data-testid="world-tab-extensions"
              onClick={() => setActiveTab('extensions')}
              className={`px-3 py-1.5 text-xs font-medium rounded-t-md border-b-2 transition-colors flex items-center gap-1.5 ${
                activeTab === 'extensions'
                  ? 'border-blue-500 text-white bg-white/[0.04]'
                  : 'border-transparent text-neutral-400 hover:text-neutral-200'
              }`}
            >
              <span>Extensions</span>
              <span className="text-[11px] font-mono-tabular px-1.5 py-0.2 rounded bg-white/[0.08] text-neutral-200">
                {connectedExtensions.length}
              </span>
            </button>
          </div>

          {activeTab === 'files' ? (
            <div className="flex-1 flex flex-col min-h-0">
              {/* File & Folder Actions Toolbar */}
              <div className="p-2.5 border-b border-white/[0.06] space-y-2 shrink-0">
                <div className="grid grid-cols-4 gap-1.5">
                  <button
                    type="button"
                    data-testid="world-new-file-btn"
                    onClick={() => {
                      setWorkspaceError(null);
                      setCreateMode((m) => (m === 'file' ? null : 'file'));
                      setCreateInput(fileCount === 0 ? 'main.js' : '');
                    }}
                    className="min-h-[38px] md:min-h-[32px] px-2 rounded bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white flex items-center justify-center gap-1"
                  >
                    <FilePlus2 className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">File</span>
                  </button>

                  <button
                    type="button"
                    data-testid="world-new-folder-btn"
                    onClick={() => {
                      setWorkspaceError(null);
                      setCreateMode((m) => (m === 'folder' ? null : 'folder'));
                      setCreateInput('');
                    }}
                    className="min-h-[38px] md:min-h-[32px] px-2 rounded bg-[#1a202c] hover:bg-[#232b3b] border border-white/10 text-xs font-medium text-neutral-100 flex items-center justify-center gap-1"
                  >
                    <FolderPlus className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">Folder</span>
                  </button>

                  <label className="min-h-[38px] md:min-h-[32px] px-2 rounded bg-[#1a202c] hover:bg-[#232b3b] border border-white/10 text-xs font-medium text-neutral-100 flex items-center justify-center gap-1 cursor-pointer">
                    <FileUp className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">Import</span>
                    <input
                      type="file"
                      multiple
                      onChange={(e) => {
                        void handleImportWorkspaceFiles(e.target.files, false);
                        e.target.value = '';
                      }}
                      className="sr-only"
                    />
                  </label>

                  <label className="min-h-[38px] md:min-h-[32px] px-2 rounded bg-[#1a202c] hover:bg-[#232b3b] border border-white/10 text-xs font-medium text-neutral-100 flex items-center justify-center gap-1 cursor-pointer">
                    <FolderUp className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">Dir</span>
                    <input
                      ref={folderInputRef}
                      type="file"
                      multiple
                      onChange={(e) => {
                        void handleImportWorkspaceFiles(e.target.files, true);
                        e.target.value = '';
                      }}
                      className="sr-only"
                    />
                  </label>
                </div>

                {selectedFolder && (
                  <div className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-blue-950/35 border border-blue-500/25 text-[11px] text-blue-200">
                    <span className="truncate font-mono-tabular">
                      Target folder: {selectedFolder}/
                    </span>
                    <button
                      type="button"
                      onClick={() => setSelectedFolder(null)}
                      className="text-blue-300 hover:text-white shrink-0"
                    >
                      Use root
                    </button>
                  </div>
                )}

                {createMode && (
                  <form onSubmit={handleSubmitCreate} className="flex items-center gap-1.5">
                    <input
                      type="text"
                      autoFocus
                      data-testid="world-create-input"
                      value={createInput}
                      onChange={(e) => setCreateInput(e.target.value)}
                      onFocus={(e) => e.currentTarget.scrollIntoView({ block: 'nearest' })}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') setCreateMode(null);
                      }}
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      enterKeyHint="done"
                      placeholder={
                        createMode === 'folder'
                          ? 'Folder name (e.g. models)'
                          : 'File name (e.g. main.js)'
                      }
                      aria-label={createMode === 'folder' ? 'New folder name' : 'New file name'}
                      className="flex-1 min-w-0 min-h-[38px] md:min-h-[30px] bg-[#090b10] border border-white/15 rounded px-2.5 text-base md:text-xs font-mono-tabular text-white focus:outline-none focus:border-blue-500"
                    />
                    <button
                      type="submit"
                      data-testid="world-create-confirm-btn"
                      className="min-h-[36px] md:min-h-[30px] px-3 rounded bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white shrink-0"
                    >
                      Create
                    </button>
                    <button
                      type="button"
                      onClick={() => setCreateMode(null)}
                      aria-label="Cancel create"
                      className="min-h-[36px] min-w-[36px] md:min-h-[30px] md:min-w-[30px] rounded bg-[#181d28] text-neutral-300 flex items-center justify-center shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </form>
                )}

                {workspaceError && (
                  <p role="alert" className="text-xs text-red-300">
                    {workspaceError}
                  </p>
                )}
              </div>

              {/* Hierarchical World Tree */}
              <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
                {treeNodes.length === 0 ? (
                  <div className="bg-[#0e1118] border border-white/[0.06] rounded-md p-3.5 space-y-2.5 text-center mt-1">
                    <p className="text-xs font-medium text-neutral-200">
                      This world has no files yet
                    </p>
                    <p className="text-[11px] text-neutral-400 leading-relaxed">
                      Create your own folders, scripts, models, and textures. Start with an entry file such as{' '}
                      <code className="text-neutral-200 font-mono-tabular">main.js</code>.
                    </p>
                    <button
                      type="button"
                      data-testid="world-quick-create-main-btn"
                      onClick={() => {
                        const res = createWorkspaceFile(workspace, 'main.js');
                        if (res.ok) {
                          onUpdateWorkspace(res.workspace);
                          const created = res.workspace.entries[res.path];
                          if (created) openFile(created);
                        }
                      }}
                      className="min-h-[38px] md:min-h-[32px] px-3 rounded bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white inline-flex items-center gap-1.5"
                    >
                      <FilePlus2 className="w-3.5 h-3.5" />
                      <span>Create main.js</span>
                    </button>
                  </div>
                ) : (
                  treeNodes.length > 0 && renderTreeNodes(treeNodes)
                )}
              </div>
            </div>
          ) : (
            /* Connected Extensions Tab */
            <div className="flex-1 overflow-y-auto p-3 space-y-4">
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-neutral-200">
                    Connected to This World
                  </h3>
                  <button
                    type="button"
                    onClick={onOpenExtensionsLibrary}
                    className="text-[11px] text-sky-400 hover:text-sky-300"
                  >
                    Manage Library
                  </button>
                </div>

                {connectedExtensions.length === 0 ? (
                  <p className="text-xs text-neutral-500 bg-[#0e1118] border border-white/[0.06] rounded-md p-3">
                    No extensions connected to this world yet. Connect reusable extensions below without copying files into your world.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {connectedExtensions.map((conn) => {
                      const ext = installedById.get(conn.id);
                      const isActive = ext?.status === 'active' && conn.enabled;
                      const hasError = ext?.status === 'error';

                      return (
                        <div
                          key={conn.id}
                          className="bg-[#0e1118] border border-white/[0.08] rounded-md p-2.5 space-y-2"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="text-xs font-semibold text-white truncate">
                                  {ext ? ext.manifest.name : conn.id}
                                </span>
                                <span className="text-[11px] font-mono-tabular text-neutral-400">
                                  v{conn.version}
                                </span>
                                {!ext ? (
                                  <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 text-[10px]">
                                    Not installed
                                  </span>
                                ) : (
                                  <span
                                    className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                                      isActive
                                        ? 'bg-emerald-500/15 text-emerald-300'
                                        : hasError
                                          ? 'bg-red-500/15 text-red-300'
                                          : 'bg-neutral-500/15 text-neutral-400'
                                    }`}
                                  >
                                    {isActive ? 'active' : hasError ? 'error' : 'disabled'}
                                  </span>
                                )}
                              </div>
                              {ext?.manifest.description && (
                                <p className="text-[11px] text-neutral-400 mt-0.5 line-clamp-1">
                                  {ext.manifest.description}
                                </p>
                              )}
                            </div>

                            <div className="flex items-center gap-1 shrink-0">
                              {ext && (
                                <button
                                  type="button"
                                  onClick={() => void onToggleConnectedExtension(conn.id, !isActive)}
                                  aria-label={
                                    isActive
                                      ? `Disable ${ext.manifest.name} in world`
                                      : `Enable ${ext.manifest.name} in world`
                                  }
                                  className={`min-h-[34px] md:min-h-[28px] px-2 rounded text-xs font-medium flex items-center gap-1 ${
                                    isActive
                                      ? 'bg-emerald-600/25 text-emerald-200 border border-emerald-500/35'
                                      : 'bg-[#1b202d] text-neutral-200 hover:bg-blue-600 hover:text-white border border-white/10'
                                  }`}
                                >
                                  <Power className="w-3.5 h-3.5" />
                                  <span>{isActive ? 'On' : 'Off'}</span>
                                </button>
                              )}

                              <button
                                type="button"
                                onClick={() => void onDisconnectExtension(conn.id)}
                                aria-label={`Disconnect ${ext ? ext.manifest.name : conn.id} from world`}
                                title="Disconnect from this world (keeps extension in library)"
                                className="min-h-[34px] min-w-[34px] md:min-h-[28px] md:min-w-[28px] rounded bg-[#181d28] hover:text-amber-300 text-neutral-400 flex items-center justify-center"
                              >
                                <Unlink className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>

                          {ext && ext.versions.length > 1 && (
                            <div className="flex items-center gap-2 pt-1 border-t border-white/[0.06]">
                              <span className="text-[11px] text-neutral-500">Version</span>
                              <select
                                aria-label={`World version for ${ext.manifest.name}`}
                                value={conn.version}
                                onChange={(e) =>
                                  void onSwitchConnectedVersion(conn.id, e.target.value)
                                }
                                className="bg-[#090b10] border border-white/10 rounded px-2 py-0.5 text-[11px] font-mono-tabular text-neutral-200"
                              >
                                {ext.versions.map((v) => (
                                  <option key={v.version} value={v.version}>
                                    v{v.version}
                                  </option>
                                ))}
                              </select>
                            </div>
                          )}

                          {ext?.status === 'error' && ext.errorMessage && (
                            <div className="text-[11px] font-mono-tabular text-red-300 bg-red-950/40 border border-red-500/25 rounded p-1.5">
                              {ext.errorMessage}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="space-y-2 pt-2 border-t border-white/[0.07]">
                <h3 className="text-xs font-semibold text-neutral-300">
                  Available Extensions
                </h3>

                {availableExtensions.length === 0 ? (
                  <div className="text-xs text-neutral-500 space-y-2 bg-[#0e1118] border border-white/[0.06] rounded-md p-3">
                    <p>
                      {installedExtensions.length === 0
                        ? 'No extensions in your library yet.'
                        : 'All installed extensions are already connected to this world.'}
                    </p>
                    <button
                      type="button"
                      onClick={onOpenExtensionsLibrary}
                      className="min-h-[34px] px-3 rounded bg-[#1b202d] hover:bg-[#232b3d] border border-white/10 text-xs font-medium text-neutral-100 inline-flex items-center gap-1.5"
                    >
                      <Blocks className="w-3.5 h-3.5" />
                      <span>Open Extensions Library</span>
                    </button>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {availableExtensions.map((ext) => (
                      <div
                        key={ext.manifest.id}
                        className="flex items-center justify-between gap-2 bg-[#0e1118] border border-white/[0.06] rounded-md px-2.5 py-2"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-neutral-100 truncate">
                            {ext.manifest.name}{' '}
                            <span className="text-[11px] font-mono-tabular text-neutral-500">
                              v{ext.manifest.version}
                            </span>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void onConnectExtension(ext.manifest.id, true)}
                          aria-label={`Connect ${ext.manifest.name} to world`}
                          className="min-h-[34px] md:min-h-[28px] px-2.5 rounded bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white shrink-0"
                        >
                          Connect
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </aside>
  );
}
