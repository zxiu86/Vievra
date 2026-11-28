import {
  Box,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  FileJson,
  FilePlus2,
  FileText,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Image as ImageIcon,
  MoreHorizontal,
  Pencil,
  Play,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  classifyWorkspaceFile,
  formatBytes,
  isJavaScriptEntryCandidate,
  type WorkspaceTreeNode,
} from '../world/workspaceLogic';

interface FileExplorerDrawerProps {
  title: string;
  tree: WorkspaceTreeNode[];
  folders: string[];
  entryFile: string | null;
  activeFilePath: string | null;
  dirtyPaths: Set<string>;
  onSelectFile: (path: string) => void;
  onCreateFile: (path: string) => { ok: boolean; error?: string };
  onCreateFolder: (path: string) => { ok: boolean; error?: string };
  onRenameEntry: (oldPath: string, newPath: string) => { ok: boolean; error?: string };
  onMoveEntry: (sourcePath: string, targetFolder: string) => { ok: boolean; error?: string };
  onDeleteEntry: (path: string) => void;
  onSetEntryFile: (path: string) => void;
  onImportFiles?: (files: FileList, preservePaths: boolean) => void | Promise<void>;
  onCloseMobile?: () => void;
}

export function FileExplorerDrawer({
  title,
  tree,
  folders,
  entryFile,
  activeFilePath,
  dirtyPaths,
  onSelectFile,
  onCreateFile,
  onCreateFolder,
  onRenameEntry,
  onMoveEntry,
  onDeleteEntry,
  onSetEntryFile,
  onImportFiles,
  onCloseMobile,
}: FileExplorerDrawerProps) {
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() => new Set());
  const [createMode, setCreateMode] = useState<'file' | 'folder' | null>(null);
  const [createParent, setCreateParent] = useState<string>('');
  const [createInput, setCreateInput] = useState<string>('');
  const [actionError, setActionError] = useState<string | null>(null);

  const [menuPath, setMenuPath] = useState<string | null>(null);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState<string>('');
  const [movingPath, setMovingPath] = useState<string | null>(null);
  const [moveTargetFolder, setMoveTargetFolder] = useState<string>('');
  const [confirmDeletePath, setConfirmDeletePath] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  // Automatically expand ancestor folders of the active file
  useEffect(() => {
    if (!activeFilePath) return;
    const parts = activeFilePath.split('/');
    if (parts.length <= 1) return;
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      for (let i = 1; i < parts.length; i++) {
        next.add(parts.slice(0, i).join('/'));
      }
      return next;
    });
  }, [activeFilePath]);

  const toggleFolder = (path: string) => {
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const beginCreate = (mode: 'file' | 'folder', parentPath = '') => {
    setActionError(null);
    setRenamingPath(null);
    setMovingPath(null);
    setConfirmDeletePath(null);
    setMenuPath(null);
    setCreateMode(mode);
    setCreateParent(parentPath);
    setCreateInput(parentPath ? `${parentPath}/` : '');
    if (parentPath) {
      setExpandedFolders((prev) => new Set(prev).add(parentPath));
    }
  };

  const submitCreate = () => {
    if (!createMode) return;
    const raw = createInput.trim();
    const res =
      createMode === 'folder' ? onCreateFolder(raw) : onCreateFile(raw);
    if (!res.ok) {
      setActionError(res.error ?? 'Could not create item.');
      return;
    }
    setActionError(null);
    setCreateMode(null);
    setCreateInput('');
    setCreateParent('');
  };

  const submitRename = () => {
    if (!renamingPath) return;
    const res = onRenameEntry(renamingPath, renameValue.trim());
    if (!res.ok) {
      setActionError(res.error ?? 'Rename failed.');
      return;
    }
    setActionError(null);
    setRenamingPath(null);
    setRenameValue('');
  };

  const submitMove = () => {
    if (!movingPath) return;
    const res = onMoveEntry(movingPath, moveTargetFolder);
    if (!res.ok) {
      setActionError(res.error ?? 'Move failed.');
      return;
    }
    setActionError(null);
    setMovingPath(null);
    if (moveTargetFolder) {
      setExpandedFolders((prev) => new Set(prev).add(moveTargetFolder));
    }
  };

  const copyImportPath = async (path: string) => {
    try {
      await navigator.clipboard?.writeText(path);
      setCopiedPath(path);
      window.setTimeout(() => setCopiedPath((p) => (p === path ? null : p)), 1200);
    } catch {
      // ignore clipboard restrictions
    }
  };

  const renderIcon = (node: WorkspaceTreeNode, isOpen: boolean) => {
    if (node.entry.type === 'folder') {
      return isOpen ? (
        <FolderOpen className="w-3.5 h-3.5 text-amber-300 shrink-0" />
      ) : (
        <Folder className="w-3.5 h-3.5 text-amber-300/80 shrink-0" />
      );
    }
    const cat = classifyWorkspaceFile(
      node.entry.path,
      node.entry.encoding ?? 'text',
      node.entry.mimeType ?? '',
    );
    if (cat === 'js') return <FileCode2 className="w-3.5 h-3.5 text-sky-400 shrink-0" />;
    if (cat === 'json') return <FileJson className="w-3.5 h-3.5 text-emerald-400 shrink-0" />;
    if (cat === 'image') return <ImageIcon className="w-3.5 h-3.5 text-violet-400 shrink-0" />;
    if (cat === 'model') return <Box className="w-3.5 h-3.5 text-amber-400 shrink-0" />;
    return <FileText className="w-3.5 h-3.5 text-neutral-400 shrink-0" />;
  };

  const renderNode = (node: WorkspaceTreeNode, depth: number) => {
    const path = node.entry.path;
    const isFolder = node.entry.type === 'folder';
    const isExpanded = expandedFolders.has(path);
    const isActive = activeFilePath === path;
    const isEntry = entryFile === path;
    const isDirty = dirtyPaths.has(path);
    const isMenuOpen = menuPath === path;
    const isRenaming = renamingPath === path;
    const isMoving = movingPath === path;
    const isDeleting = confirmDeletePath === path;
    const isJsCandidate = !isFolder && isJavaScriptEntryCandidate(path);

    return (
      <div key={path}>
        {isRenaming ? (
          <div
            style={{ paddingLeft: `${8 + depth * 12}px` }}
            className="pr-2 py-1 flex items-center gap-1 bg-[#161c28]"
          >
            <input
              type="text"
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submitRename();
                if (e.key === 'Escape') setRenamingPath(null);
              }}
              aria-label={`Rename ${path}`}
              autoFocus
              className="flex-1 min-w-0 min-h-[34px] bg-[#090b10] border border-blue-500/60 rounded-sm px-2 text-base sm:text-xs font-mono-tabular text-white focus:outline-none"
            />
            <button
              type="button"
              onClick={submitRename}
              className="min-h-[34px] px-2 rounded-sm bg-blue-600 text-[11px] font-semibold text-white shrink-0"
            >
              OK
            </button>
            <button
              type="button"
              onClick={() => setRenamingPath(null)}
              className="min-h-[34px] px-1.5 rounded-sm text-neutral-400 hover:text-white shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <div
            style={{ paddingLeft: `${8 + depth * 12}px` }}
            className={`group pr-1 flex items-center justify-between gap-1 min-h-[40px] sm:min-h-[32px] border-l-2 transition-colors ${
              isActive
                ? 'bg-[#1a2232] border-blue-500 text-white'
                : 'border-transparent hover:bg-white/[0.04] text-neutral-300'
            }`}
          >
            <button
              type="button"
              data-testid={`explorer-item-${path}`}
              onClick={() => {
                if (isFolder) {
                  toggleFolder(path);
                } else {
                  onSelectFile(path);
                  setMenuPath(null);
                  onCloseMobile?.();
                }
              }}
              className="flex-1 min-w-0 flex items-center gap-1.5 py-1.5 text-left"
            >
              {isFolder ? (
                isExpanded ? (
                  <ChevronDown className="w-3 h-3 text-neutral-500 shrink-0" />
                ) : (
                  <ChevronRight className="w-3 h-3 text-neutral-500 shrink-0" />
                )
              ) : (
                <span className="w-3 shrink-0" />
              )}
              {renderIcon(node, isExpanded)}
              <span className="text-xs font-mono-tabular truncate">{node.name}</span>
              {isDirty && (
                <span className="text-amber-400 text-xs font-bold shrink-0" title="Unsaved changes">
                  *
                </span>
              )}
              {isEntry && (
                <span
                  className="text-[10px] font-mono-tabular uppercase tracking-wider text-emerald-400 shrink-0 ml-1"
                  title="Execution entry file"
                >
                  entry
                </span>
              )}
            </button>

            <button
              type="button"
              aria-label={`Actions for ${path}`}
              data-testid={`explorer-actions-${path}`}
              onClick={(e) => {
                e.stopPropagation();
                setActionError(null);
                setConfirmDeletePath(null);
                setMovingPath(null);
                setMenuPath((cur) => (cur === path ? null : path));
              }}
              className="min-h-[36px] min-w-[36px] sm:min-h-[28px] sm:min-w-[28px] rounded-sm text-neutral-400 hover:text-white hover:bg-white/10 flex items-center justify-center shrink-0"
            >
              <MoreHorizontal className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Contextual Actions Strip */}
        {isMenuOpen && !isRenaming && (
          <div
            style={{ paddingLeft: `${18 + depth * 12}px` }}
            className="pr-2 py-1.5 bg-[#121722] border-y border-white/[0.06] flex flex-wrap items-center gap-1"
          >
            {isFolder && (
              <>
                <button
                  type="button"
                  onClick={() => beginCreate('file', path)}
                  className="min-h-[32px] sm:min-h-[26px] px-2 rounded-sm bg-[#1c2333] hover:bg-[#263046] text-[11px] text-neutral-100 flex items-center gap-1"
                >
                  <FilePlus2 className="w-3 h-3" />
                  <span>+ File</span>
                </button>
                <button
                  type="button"
                  onClick={() => beginCreate('folder', path)}
                  className="min-h-[32px] sm:min-h-[26px] px-2 rounded-sm bg-[#1c2333] hover:bg-[#263046] text-[11px] text-neutral-100 flex items-center gap-1"
                >
                  <FolderPlus className="w-3 h-3" />
                  <span>+ Folder</span>
                </button>
              </>
            )}

            {isJsCandidate && !isEntry && (
              <button
                type="button"
                onClick={() => {
                  onSetEntryFile(path);
                  setMenuPath(null);
                }}
                className="min-h-[32px] sm:min-h-[26px] px-2 rounded-sm bg-emerald-950/70 hover:bg-emerald-900/80 border border-emerald-500/30 text-[11px] text-emerald-200 flex items-center gap-1"
              >
                <Play className="w-3 h-3" />
                <span>Set Entry</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setMenuPath(null);
                setRenamingPath(path);
                setRenameValue(path);
              }}
              className="min-h-[32px] sm:min-h-[26px] px-2 rounded-sm bg-[#1c2333] hover:bg-[#263046] text-[11px] text-neutral-200 flex items-center gap-1"
            >
              <Pencil className="w-3 h-3" />
              <span>Rename</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setMenuPath(null);
                setMovingPath(path);
                const parentSlash = path.lastIndexOf('/');
                setMoveTargetFolder(parentSlash >= 0 ? path.slice(0, parentSlash) : '');
              }}
              className="min-h-[32px] sm:min-h-[26px] px-2 rounded-sm bg-[#1c2333] hover:bg-[#263046] text-[11px] text-neutral-200 flex items-center gap-1"
            >
              <FolderInput className="w-3 h-3" />
              <span>Move</span>
            </button>

            {!isFolder && (
              <button
                type="button"
                onClick={() => void copyImportPath(path)}
                className="min-h-[32px] sm:min-h-[26px] px-2 rounded-sm bg-[#1c2333] hover:bg-[#263046] text-[11px] text-neutral-200 flex items-center gap-1"
              >
                <Copy className="w-3 h-3" />
                <span>{copiedPath === path ? 'Copied' : 'Copy Path'}</span>
              </button>
            )}

            <button
              type="button"
              data-testid={`explorer-delete-${path}`}
              onClick={() => {
                setMenuPath(null);
                setConfirmDeletePath(path);
              }}
              className="min-h-[32px] sm:min-h-[26px] px-2 rounded-sm bg-red-950/60 hover:bg-red-900/70 text-[11px] text-red-200 flex items-center gap-1"
            >
              <Trash2 className="w-3 h-3" />
              <span>Delete</span>
            </button>

            {!isFolder && node.entry.size !== undefined && (
              <span className="text-[10px] font-mono-tabular text-neutral-500 ml-auto">
                {formatBytes(node.entry.size)}
              </span>
            )}
          </div>
        )}

        {/* Move Picker */}
        {isMoving && (
          <div
            style={{ paddingLeft: `${18 + depth * 12}px` }}
            className="pr-2 py-1.5 bg-[#121722] border-y border-blue-500/25 space-y-1.5"
          >
            <div className="text-[11px] text-neutral-300">Move "{node.name}" to folder:</div>
            <div className="flex items-center gap-1">
              <select
                value={moveTargetFolder}
                onChange={(e) => setMoveTargetFolder(e.target.value)}
                aria-label={`Destination folder for ${path}`}
                className="flex-1 min-w-0 min-h-[34px] bg-[#090b10] border border-white/15 rounded-sm px-2 text-xs font-mono-tabular text-white focus:outline-none focus:border-blue-500"
              >
                <option value="">/ (root)</option>
                {folders
                  .filter((f) => f !== path && !f.startsWith(`${path}/`))
                  .map((f) => (
                    <option key={f} value={f}>
                      /{f}
                    </option>
                  ))}
              </select>
              <button
                type="button"
                onClick={submitMove}
                className="min-h-[34px] px-2.5 rounded-sm bg-blue-600 text-[11px] font-semibold text-white shrink-0"
              >
                Move
              </button>
              <button
                type="button"
                onClick={() => setMovingPath(null)}
                className="min-h-[34px] px-1.5 text-neutral-400 hover:text-white shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Delete Confirmation */}
        {isDeleting && (
          <div
            style={{ paddingLeft: `${18 + depth * 12}px` }}
            className="pr-2 py-1.5 bg-red-950/35 border-y border-red-500/25 flex items-center justify-between gap-2"
          >
            <span className="text-[11px] text-red-200 truncate">
              Delete {isFolder ? 'folder & contents' : node.name}?
            </span>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                data-testid={`explorer-confirm-delete-${path}`}
                onClick={() => {
                  onDeleteEntry(path);
                  setConfirmDeletePath(null);
                }}
                className="min-h-[30px] px-2.5 rounded-sm bg-red-600 hover:bg-red-500 text-[11px] font-semibold text-white"
              >
                Delete
              </button>
              <button
                type="button"
                onClick={() => setConfirmDeletePath(null)}
                className="min-h-[30px] px-2 rounded-sm bg-[#1c2333] text-[11px] text-neutral-200"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {isFolder && isExpanded && node.children.map((child) => renderNode(child, depth + 1))}
      </div>
    );
  };

  return (
    <div
      data-testid="file-explorer-drawer"
      className="flex flex-col h-full bg-[#0e1118] border-r border-white/[0.08] select-none"
    >
      {/* Explorer Header */}
      <div className="h-9 px-2.5 border-b border-white/[0.07] flex items-center justify-between gap-1.5 shrink-0">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400 truncate">
          {title}
        </span>
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            data-testid="explorer-new-file-btn"
            onClick={() => beginCreate('file')}
            title="New File"
            aria-label="New File"
            className="min-h-[32px] min-w-[32px] sm:min-h-[26px] sm:min-w-[26px] rounded-sm text-neutral-300 hover:text-white hover:bg-white/10 flex items-center justify-center"
          >
            <FilePlus2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            data-testid="explorer-new-folder-btn"
            onClick={() => beginCreate('folder')}
            title="New Folder"
            aria-label="New Folder"
            className="min-h-[32px] min-w-[32px] sm:min-h-[26px] sm:min-w-[26px] rounded-sm text-neutral-300 hover:text-white hover:bg-white/10 flex items-center justify-center"
          >
            <FolderPlus className="w-3.5 h-3.5" />
          </button>
          {onImportFiles && (
            <>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title="Import Files"
                aria-label="Import Files"
                className="min-h-[32px] min-w-[32px] sm:min-h-[26px] sm:min-w-[26px] rounded-sm text-neutral-300 hover:text-white hover:bg-white/10 flex items-center justify-center"
              >
                <Upload className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => folderInputRef.current?.click()}
                title="Import Folder"
                aria-label="Import Folder"
                className="min-h-[32px] min-w-[32px] sm:min-h-[26px] sm:min-w-[26px] rounded-sm text-neutral-300 hover:text-white hover:bg-white/10 flex items-center justify-center"
              >
                <FolderInput className="w-3.5 h-3.5" />
              </button>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                onChange={(e) => {
                  if (e.target.files?.length) void onImportFiles(e.target.files, false);
                  e.target.value = '';
                }}
                className="sr-only"
              />
              <input
                ref={folderInputRef}
                type="file"
                webkitdirectory=""
                multiple
                onChange={(e) => {
                  if (e.target.files?.length) void onImportFiles(e.target.files, true);
                  e.target.value = '';
                }}
                className="sr-only"
              />
            </>
          )}
          {onCloseMobile && (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close file explorer"
              className="min-h-[32px] min-w-[32px] rounded-sm text-neutral-400 hover:text-white hover:bg-white/10 flex items-center justify-center md:hidden"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Inline Create File / Folder Form */}
      {createMode && (
        <div className="p-2 bg-[#131823] border-b border-white/[0.08] space-y-1.5 shrink-0">
          <div className="text-[11px] text-neutral-300">
            {createMode === 'folder' ? 'New folder path' : 'New file path'}
            {createParent ? ` (inside ${createParent})` : ''}:
          </div>
          <div className="flex items-center gap-1">
            <input
              type="text"
              data-testid="explorer-create-input"
              value={createInput}
              onChange={(e) => setCreateInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submitCreate();
                if (e.key === 'Escape') {
                  setCreateMode(null);
                  setActionError(null);
                }
              }}
              placeholder={createMode === 'folder' ? 'e.g. districts/harbor' : 'e.g. main.js or lib/sky.js'}
              autoFocus
              className="flex-1 min-w-0 min-h-[36px] sm:min-h-[30px] bg-[#090b10] border border-blue-500/60 rounded-sm px-2 text-base sm:text-xs font-mono-tabular text-white focus:outline-none"
            />
            <button
              type="button"
              data-testid="explorer-create-submit"
              onClick={submitCreate}
              className="min-h-[36px] sm:min-h-[30px] px-2.5 rounded-sm bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white shrink-0"
            >
              Add
            </button>
          </div>
        </div>
      )}

      {actionError && (
        <div className="px-2.5 py-1.5 bg-red-950/60 border-b border-red-500/30 text-[11px] text-red-200 flex items-center justify-between gap-2 shrink-0">
          <span className="truncate">{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="text-red-300 hover:text-white shrink-0"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* Scrollable Tree */}
      <div className="flex-1 overflow-y-auto py-1">
        {tree.length === 0 ? (
          <div className="px-3 py-6 text-center space-y-2">
            <p className="text-xs text-neutral-400">No files yet.</p>
            <p className="text-[11px] text-neutral-500">
              Create a file or folder, or import existing scripts and 3D assets.
            </p>
          </div>
        ) : (
          tree.map((node) => renderNode(node, 0))
        )}
      </div>
    </div>
  );
}
