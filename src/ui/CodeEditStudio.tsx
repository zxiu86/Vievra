import {
  Blocks,
  ChevronDown,
  Download,
  FileCode2,
  FolderTree,
  List,
  Maximize2,
  Minimize2,
  PanelLeft,
  Play,
  Plus,
  RotateCw,
  Save,
  SlidersHorizontal,
  Square,
  Trash2,
  Unplug,
  Upload,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ProjectExtensionState,
  WorldWorkspaceData,
} from '../core/types';
import { inferFileKind } from '../extensions/ExtensionRunner';
import {
  NEW_EXTENSION_TEMPLATE,
  type ExtensionFile,
  type ExtensionManifest,
  type ExtensionRecord,
} from '../extensions/ExtensionTypes';
import {
  buildExtensionTree,
  createExtensionFile,
  createExtensionFolder,
  deleteExtensionEntry,
  getExtensionEntryCandidates,
  listExtensionFolders,
  moveExtensionEntry,
  normalizeExtensionWorkspace,
  renameExtensionEntry,
  type ExtensionWorkspaceSnapshot,
} from '../extensions/extensionWorkspaceLogic';
import type { WorldRuntimeState } from '../world/WorldRunner';
import {
  buildWorkspaceTree,
  createWorkspaceFile,
  createWorkspaceFolder,
  deleteWorkspaceEntry,
  isCodeEditableEntry,
  isTextImportableFile,
  listWorkspaceFolders,
  moveWorkspaceEntry,
  normalizeWorkspacePath,
  renameWorkspaceEntry,
  setWorkspaceEntryFile,
  updateWorkspaceFileContent,
} from '../world/workspaceLogic';
import { AssetPreviewPane } from './AssetPreviewPane';
import { CodeEditor } from './CodeEditor';
import { FileExplorerDrawer } from './FileExplorerDrawer';
import {
  clearTabDrafts,
  closeStudioTab,
  createEmptyTabState,
  getDirtyTabPaths,
  isTabDirty,
  migrateTabPaths,
  openStudioTab,
  parseDiagnosticErrorLocation,
  removeTabPaths,
  updateTabDraft,
  type StudioContextTabState,
} from './studioTabsLogic';

export type StudioMode = 'world' | 'extensions';

interface CodeEditStudioProps {
  open: boolean;
  mode: StudioMode;
  onChangeMode: (mode: StudioMode) => void;
  onClose: () => void;

  // World workspace
  workspace: WorldWorkspaceData;
  worldRuntime: WorldRuntimeState;
  onUpdateWorkspace: (next: WorldWorkspaceData, options?: { runAfter?: boolean }) => void;
  onRunWorld: (wsOverride?: WorldWorkspaceData) => Promise<{ ok: boolean; error?: string }>;
  onStopWorld: () => Promise<void>;

  // Connected extensions (per world)
  connectedExtensions: ProjectExtensionState[];
  installedExtensions: ExtensionRecord[];
  onConnectExtension: (id: string, enableAfter: boolean) => Promise<{ ok: boolean; error?: string }>;
  onToggleConnectedExtension: (id: string, enable: boolean) => Promise<void>;
  onDisconnectExtension: (id: string) => Promise<void>;
  onSwitchConnectedVersion: (id: string, version: string) => Promise<{ ok: boolean; error?: string }>;

  // Extension library & editing
  onActivateExtension: (id: string) => Promise<{ ok: boolean; error?: string }>;
  onDisableExtension: (id: string) => Promise<void>;
  onReloadExtension: (id: string) => Promise<{ ok: boolean; error?: string }>;
  onRemoveExtension: (id: string) => Promise<void>;
  onExportExtension: (id: string) => void;
  onSaveExtension: (
    manifest: ExtensionManifest,
    files: Record<string, ExtensionFile>,
    isNew: boolean,
    options: { runAfter: boolean; saveVersion: boolean; folders?: string[] },
  ) => Promise<{ ok: boolean; error?: string }>;
  onImportExtensionFiles: (fileList: FileList) => Promise<{ ok: boolean; error?: string }>;
}

const WORLD_CTX_KEY = '__world__';

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error(`Failed reading ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function formatExecutionStateLabel(status: string): { label: string; colorClass: string } {
  switch (status) {
    case 'initializing':
      return { label: 'Initializing', colorClass: 'text-sky-400' };
    case 'running':
      return { label: 'Running', colorClass: 'text-emerald-400' };
    case 'stopping':
      return { label: 'Stopping', colorClass: 'text-amber-400' };
    case 'failed':
      return { label: 'Failed', colorClass: 'text-red-400' };
    case 'disabled':
      return { label: 'Disabled', colorClass: 'text-neutral-400' };
    default:
      return { label: 'Idle', colorClass: 'text-neutral-400' };
  }
}

export function CodeEditStudio(props: CodeEditStudioProps) {
  const {
    open,
    mode,
    onChangeMode,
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
    onActivateExtension,
    onDisableExtension,
    onReloadExtension,
    onRemoveExtension,
    onExportExtension,
    onSaveExtension,
    onImportExtensionFiles,
  } = props;

  // Layout & mobile keyboard state
  const [fullScreen, setFullScreen] = useState(false);
  const [explorerOpen, setExplorerOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true,
  );
  const [showConnectionsDrawer, setShowConnectionsDrawer] = useState(false);
  const [showExtensionsList, setShowExtensionsList] = useState(false);
  const [showExtMeta, setShowExtMeta] = useState(false);
  const [dismissedError, setDismissedError] = useState<string | null>(null);
  const [jumpTarget, setJumpTarget] = useState<{ line: number; token: number } | null>(null);

  const [viewportMetrics, setViewportMetrics] = useState<{
    height: number;
    offsetTop: number;
    keyboardOpen: boolean;
    compactHeight: boolean;
    isMobile: boolean;
  }>(() => {
    const w = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const h = typeof window !== 'undefined' ? window.innerHeight : 800;
    return {
      height: h,
      offsetTop: 0,
      keyboardOpen: false,
      compactHeight: h < 500,
      isMobile: w < 768,
    };
  });

  // Single stable visualViewport listener mounted once
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let baselineHeight = window.innerHeight;

    const update = () => {
      const vv = window.visualViewport;
      const w = window.innerWidth;
      const currentH = vv ? Math.round(vv.height) : window.innerHeight;
      const offsetTop = vv ? Math.round(vv.offsetTop) : 0;
      if (window.innerHeight > baselineHeight) {
        baselineHeight = window.innerHeight;
      }
      const isMobile = w < 768;
      const keyboardOpen = isMobile && baselineHeight - currentH > 110;
      const compactHeight = currentH < 480 || keyboardOpen;
      setViewportMetrics((prev) =>
        prev.height === currentH &&
        prev.offsetTop === offsetTop &&
        prev.keyboardOpen === keyboardOpen &&
        prev.compactHeight === compactHeight &&
        prev.isMobile === isMobile
          ? prev
          : { height: currentH, offsetTop, keyboardOpen, compactHeight, isMobile },
      );
    };

    update();
    window.addEventListener('resize', update);
    const vv = window.visualViewport;
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    return () => {
      window.removeEventListener('resize', update);
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
    };
  }, []);

  // Ensure slide-over explorer drawer does not cover the code editor when entering mobile viewport
  const prevIsMobileRef = useRef<boolean>(viewportMetrics.isMobile);
  useEffect(() => {
    if (viewportMetrics.isMobile && !prevIsMobileRef.current) {
      setExplorerOpen(false);
    }
    prevIsMobileRef.current = viewportMetrics.isMobile;
  }, [viewportMetrics.isMobile]);

  // Selected Extension ID for Extensions Mode
  const [selectedExtId, setSelectedExtId] = useState<string | null>(null);
  const [creatingNewExt, setCreatingNewExt] = useState(false);

  // Extension editable local snapshot (supports unsaved files, folders, and manifest edits)
  const [extDraftMap, setExtDraftMap] = useState<
    Record<
      string,
      {
        manifest: ExtensionManifest;
        workspace: ExtensionWorkspaceSnapshot;
        dirtyMeta: boolean;
        dirtyStructure: boolean;
      }
    >
  >({});

  // Tab & text draft buffers keyed by context (`__world__` or `ext:<id>`)
  const [tabStates, setTabStates] = useState<Record<string, StudioContextTabState>>({});

  // World structural changes auto-open initial entry file on first open
  useEffect(() => {
    if (!open) return;
    setTabStates((prev) => {
      const current = prev[WORLD_CTX_KEY] ?? createEmptyTabState();
      if (current.activeTab && workspace.entries[current.activeTab]?.type === 'file') {
        return prev;
      }
      const initialPath =
        (workspace.entryFile && workspace.entries[workspace.entryFile]
          ? workspace.entryFile
          : Object.keys(workspace.entries)
              .filter((k) => workspace.entries[k].type === 'file')
              .sort()[0]) ?? null;
      if (!initialPath) return prev;
      return {
        ...prev,
        [WORLD_CTX_KEY]: openStudioTab(current, initialPath),
      };
    });
  }, [open, workspace.entryFile, workspace.entries]);

  // Keep selected extension valid when extension list changes
  useEffect(() => {
    if (creatingNewExt) return;
    if (selectedExtId && installedExtensions.some((e) => e.manifest.id === selectedExtId)) {
      return;
    }
    setSelectedExtId(installedExtensions[0]?.manifest.id ?? null);
  }, [installedExtensions, selectedExtId, creatingNewExt]);

  const activeExt = useMemo(
    () =>
      !creatingNewExt && selectedExtId
        ? installedExtensions.find((e) => e.manifest.id === selectedExtId) ?? null
        : null,
    [installedExtensions, selectedExtId, creatingNewExt],
  );

  // Initialize / refresh extension draft workspace snapshot when not structurally dirty
  useEffect(() => {
    if (!activeExt) return;
    const key = `ext:${activeExt.manifest.id}`;
    setExtDraftMap((prev) => {
      const existing = prev[key];
      if (existing && (existing.dirtyMeta || existing.dirtyStructure)) {
        return prev;
      }
      const norm = normalizeExtensionWorkspace(
        activeExt.files,
        activeExt.folders ?? [],
        activeExt.manifest.entry,
      );
      return {
        ...prev,
        [key]: {
          manifest: { ...activeExt.manifest },
          workspace: norm,
          dirtyMeta: false,
          dirtyStructure: false,
        },
      };
    });

    setTabStates((prev) => {
      const cur = prev[key] ?? createEmptyTabState();
      if (cur.activeTab && activeExt.files[cur.activeTab]) return prev;
      const initial = activeExt.files[activeExt.manifest.entry]
        ? activeExt.manifest.entry
        : Object.keys(activeExt.files).sort()[0] ?? null;
      if (!initial) return prev;
      return {
        ...prev,
        [key]: openStudioTab(cur, initial),
      };
    });
  }, [activeExt]);

  // New Extension draft builder
  const startCreateNewExtension = () => {
    const newId = `ext.custom-${Date.now().toString(36).slice(-4)}`;
    const manifest: ExtensionManifest = {
      id: newId,
      name: 'Custom Extension',
      version: '1.0.0',
      author: 'User',
      description: '',
      entry: 'index.js',
    };
    const files: Record<string, ExtensionFile> = {
      'index.js': {
        path: 'index.js',
        kind: 'js',
        content: NEW_EXTENSION_TEMPLATE,
        updatedAt: Date.now(),
      },
    };
    const key = `ext:__new__`;
    setCreatingNewExt(true);
    setSelectedExtId(null);
    setShowExtMeta(false);
    setShowExtensionsList(false);
    if (viewportMetrics.isMobile) {
      setExplorerOpen(false);
    }
    setExtDraftMap((prev) => ({
      ...prev,
      [key]: {
        manifest,
        workspace: normalizeExtensionWorkspace(files, [], 'index.js'),
        dirtyMeta: true,
        dirtyStructure: true,
      },
    }));
    setTabStates((prev) => ({
      ...prev,
      [key]: openStudioTab(createEmptyTabState(), 'index.js'),
    }));
  };

  const activeCtxKey =
    mode === 'world'
      ? WORLD_CTX_KEY
      : creatingNewExt
        ? 'ext:__new__'
        : activeExt
          ? `ext:${activeExt.manifest.id}`
          : 'ext:__none__';

  const activeTabState = tabStates[activeCtxKey] ?? createEmptyTabState();
  const activeFilePath = activeTabState.activeTab;

  // World computed values
  const worldTree = useMemo(() => buildWorkspaceTree(workspace.entries), [workspace.entries]);
  const worldFolders = useMemo(() => listWorkspaceFolders(workspace), [workspace]);

  // Extension computed values
  const currentExtDraft =
    mode === 'extensions' ? extDraftMap[activeCtxKey] ?? null : null;
  const extTree = useMemo(
    () => (currentExtDraft ? buildExtensionTree(currentExtDraft.workspace) : []),
    [currentExtDraft],
  );
  const extFolders = useMemo(
    () => (currentExtDraft ? listExtensionFolders(currentExtDraft.workspace) : []),
    [currentExtDraft],
  );

  const [extActionStatus, setExtActionStatus] = useState<{ ok: boolean; message: string } | null>(
    null,
  );
  const extImportRef = useRef<HTMLInputElement | null>(null);
  const extFolderImportRef = useRef<HTMLInputElement | null>(null);

  // Helper to get committed WorldWorkspaceData (merging unsaved world drafts)
  const buildCommittedWorldWorkspace = useCallback((): WorldWorkspaceData => {
    const worldTabs = tabStates[WORLD_CTX_KEY];
    if (!worldTabs) return workspace;
    let next = workspace;
    for (const [path, content] of Object.entries(worldTabs.drafts)) {
      if (next.entries[path]?.type === 'file') {
        next = updateWorkspaceFileContent(next, path, content);
      }
    }
    return next;
  }, [tabStates, workspace]);

  const handleSaveWorldDrafts = useCallback((): WorldWorkspaceData => {
    const nextWs = buildCommittedWorldWorkspace();
    if (nextWs !== workspace) {
      onUpdateWorkspace(nextWs, { runAfter: false });
    }
    setTabStates((prev) => ({
      ...prev,
      [WORLD_CTX_KEY]: clearTabDrafts(prev[WORLD_CTX_KEY] ?? createEmptyTabState()),
    }));
    return nextWs;
  }, [buildCommittedWorldWorkspace, onUpdateWorkspace, workspace]);

  const handleSaveAndRunWorld = useCallback(async () => {
    setDismissedError(null);
    const nextWs = handleSaveWorldDrafts();
    await onRunWorld(nextWs);
  }, [handleSaveWorldDrafts, onRunWorld]);

  // Extension Save / Save & Run
  const buildCommittedExtension = useCallback(
    (ctxKey: string): { manifest: ExtensionManifest; files: Record<string, ExtensionFile>; folders: string[] } | null => {
      const draftState = extDraftMap[ctxKey];
      if (!draftState) return null;
      const tabs = tabStates[ctxKey];
      const nextFiles: Record<string, ExtensionFile> = { ...draftState.workspace.files };
      if (tabs) {
        for (const [path, content] of Object.entries(tabs.drafts)) {
          const existing = nextFiles[path];
          if (existing) {
            nextFiles[path] = { ...existing, content, updatedAt: Date.now() };
          }
        }
      }
      const manifest: ExtensionManifest = {
        ...draftState.manifest,
        entry: draftState.workspace.entry,
      };
      return {
        manifest,
        files: nextFiles,
        folders: draftState.workspace.folders,
      };
    },
    [extDraftMap, tabStates],
  );

  const handleSaveExtensionAction = useCallback(
    async (options: { runAfter: boolean; saveVersion: boolean }) => {
      const payload = buildCommittedExtension(activeCtxKey);
      if (!payload) return;
      setDismissedError(null);
      setExtActionStatus(null);
      const res = await onSaveExtension(
        payload.manifest,
        payload.files,
        creatingNewExt,
        {
          runAfter: options.runAfter,
          saveVersion: options.saveVersion,
          folders: payload.folders,
        },
      );
      if (!res.ok) {
        setExtActionStatus({ ok: false, message: res.error ?? 'Extension save failed.' });
        return;
      }
      const cleanId = payload.manifest.id.trim();
      const targetKey = `ext:${cleanId}`;
      const normWs = normalizeExtensionWorkspace(
        payload.files,
        payload.folders,
        payload.manifest.entry,
      );
      setExtDraftMap((prev) => {
        const next = { ...prev };
        if (creatingNewExt) delete next['ext:__new__'];
        next[targetKey] = {
          manifest: { ...payload.manifest, id: cleanId },
          workspace: normWs,
          dirtyMeta: false,
          dirtyStructure: false,
        };
        return next;
      });
      setTabStates((prev) => {
        const cur = prev[activeCtxKey] ?? createEmptyTabState();
        const next = { ...prev };
        if (creatingNewExt) delete next['ext:__new__'];
        next[targetKey] = clearTabDrafts(cur);
        return next;
      });
      if (creatingNewExt) {
        setCreatingNewExt(false);
        setSelectedExtId(cleanId);
      }
      setExtActionStatus({
        ok: true,
        message: options.runAfter
          ? `${payload.manifest.name} saved and running.`
          : options.saveVersion
            ? `Saved v${payload.manifest.version} snapshot.`
            : `${payload.manifest.name} saved.`,
      });
    },
    [activeCtxKey, buildCommittedExtension, creatingNewExt, onSaveExtension],
  );

  // Keyboard shortcut Ctrl/Cmd + S to save active context
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (mode === 'world') {
          handleSaveWorldDrafts();
        } else if (currentExtDraft) {
          void handleSaveExtensionAction({ runAfter: false, saveVersion: false });
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, mode, currentExtDraft, handleSaveWorldDrafts, handleSaveExtensionAction]);

  // World File Explorer Callbacks
  const worldFileActions = {
    onSelectFile: (path: string) => {
      setTabStates((prev) => ({
        ...prev,
        [WORLD_CTX_KEY]: openStudioTab(prev[WORLD_CTX_KEY] ?? createEmptyTabState(), path),
      }));
    },
    onCreateFile: (rawPath: string) => {
      const res = createWorkspaceFile(workspace, rawPath);
      if (!res.ok) return res;
      onUpdateWorkspace(res.workspace);
      setTabStates((prev) => ({
        ...prev,
        [WORLD_CTX_KEY]: openStudioTab(prev[WORLD_CTX_KEY] ?? createEmptyTabState(), res.path),
      }));
      return { ok: true };
    },
    onCreateFolder: (rawPath: string) => {
      const res = createWorkspaceFolder(workspace, rawPath);
      if (!res.ok) return res;
      onUpdateWorkspace(res.workspace);
      return { ok: true };
    },
    onRenameEntry: (oldPath: string, newPath: string) => {
      const isFolder = workspace.entries[oldPath]?.type === 'folder';
      const res = renameWorkspaceEntry(workspace, oldPath, newPath);
      if (!res.ok) return res;
      onUpdateWorkspace(res.workspace);
      setTabStates((prev) => ({
        ...prev,
        [WORLD_CTX_KEY]: migrateTabPaths(
          prev[WORLD_CTX_KEY] ?? createEmptyTabState(),
          oldPath,
          res.newPath,
          isFolder,
        ),
      }));
      return { ok: true };
    },
    onMoveEntry: (sourcePath: string, targetFolder: string) => {
      const isFolder = workspace.entries[sourcePath]?.type === 'folder';
      const res = moveWorkspaceEntry(workspace, sourcePath, targetFolder);
      if (!res.ok) return res;
      onUpdateWorkspace(res.workspace);
      setTabStates((prev) => ({
        ...prev,
        [WORLD_CTX_KEY]: migrateTabPaths(
          prev[WORLD_CTX_KEY] ?? createEmptyTabState(),
          sourcePath,
          res.newPath,
          isFolder,
        ),
      }));
      return { ok: true };
    },
    onDeleteEntry: (path: string) => {
      const isFolder = workspace.entries[path]?.type === 'folder';
      const nextWs = deleteWorkspaceEntry(workspace, path);
      onUpdateWorkspace(nextWs);
      setTabStates((prev) => ({
        ...prev,
        [WORLD_CTX_KEY]: removeTabPaths(
          prev[WORLD_CTX_KEY] ?? createEmptyTabState(),
          path,
          isFolder,
        ),
      }));
    },
    onSetEntryFile: (path: string) => {
      onUpdateWorkspace(setWorkspaceEntryFile(workspace, path));
    },
    onImportFiles: async (fileList: FileList, preservePaths: boolean) => {
      let next = workspace;
      let firstOpened: string | null = null;
      const filesArr = Array.from(fileList);
      if (filesArr.length === 0) return;

      let stripPrefix = '';
      if (preservePaths && filesArr[0].webkitRelativePath) {
        const firstRel = filesArr[0].webkitRelativePath;
        const idx = firstRel.indexOf('/');
        if (idx > 0) stripPrefix = firstRel.slice(0, idx + 1);
      }

      for (const file of filesArr) {
        let rel = preservePaths && file.webkitRelativePath ? file.webkitRelativePath : file.name;
        if (stripPrefix && rel.startsWith(stripPrefix)) {
          rel = rel.slice(stripPrefix.length);
        }
        const clean = normalizeWorkspacePath(rel);
        if (!clean) continue;

        const isText = isTextImportableFile(clean, file.type);
        const content = isText ? await file.text() : await readFileAsDataUrl(file);
        const res = createWorkspaceFile(next, clean, {
          content,
          encoding: isText ? 'text' : 'dataUrl',
          mimeType: file.type || undefined,
          size: file.size,
          overwrite: true,
        });
        if (res.ok) {
          next = res.workspace;
          if (!firstOpened) firstOpened = res.path;
        }
      }
      onUpdateWorkspace(next);
      if (firstOpened) {
        setTabStates((prev) => ({
          ...prev,
          [WORLD_CTX_KEY]: openStudioTab(prev[WORLD_CTX_KEY] ?? createEmptyTabState(), firstOpened!),
        }));
      }
    },
  };

  // Extension File Explorer Callbacks (operates cleanly on currentExtDraft!)
  const updateExtDraft = (
    updater: (cur: {
      manifest: ExtensionManifest;
      workspace: ExtensionWorkspaceSnapshot;
      dirtyMeta: boolean;
      dirtyStructure: boolean;
    }) => {
      manifest: ExtensionManifest;
      workspace: ExtensionWorkspaceSnapshot;
      dirtyMeta: boolean;
      dirtyStructure: boolean;
    },
  ) => {
    setExtDraftMap((prev) => {
      const cur = prev[activeCtxKey];
      if (!cur) return prev;
      return {
        ...prev,
        [activeCtxKey]: updater(cur),
      };
    });
  };

  const extFileActions = {
    onSelectFile: (path: string) => {
      setShowExtMeta(false);
      setTabStates((prev) => ({
        ...prev,
        [activeCtxKey]: openStudioTab(prev[activeCtxKey] ?? createEmptyTabState(), path),
      }));
    },
    onCreateFile: (rawPath: string) => {
      if (!currentExtDraft) return { ok: false, error: 'No extension selected.' };
      const res = createExtensionFile(currentExtDraft.workspace, rawPath);
      if (!res.ok) return res;
      updateExtDraft((cur) => ({
        ...cur,
        workspace: res.workspace,
        dirtyStructure: true,
      }));
      setShowExtMeta(false);
      setTabStates((prev) => ({
        ...prev,
        [activeCtxKey]: openStudioTab(prev[activeCtxKey] ?? createEmptyTabState(), res.path),
      }));
      return { ok: true };
    },
    onCreateFolder: (rawPath: string) => {
      if (!currentExtDraft) return { ok: false, error: 'No extension selected.' };
      const res = createExtensionFolder(currentExtDraft.workspace, rawPath);
      if (!res.ok) return res;
      updateExtDraft((cur) => ({
        ...cur,
        workspace: res.workspace,
        dirtyStructure: true,
      }));
      return { ok: true };
    },
    onRenameEntry: (oldPath: string, newPath: string) => {
      if (!currentExtDraft) return { ok: false, error: 'No extension selected.' };
      const isFolder = currentExtDraft.workspace.folders.includes(oldPath);
      const res = renameExtensionEntry(currentExtDraft.workspace, oldPath, newPath);
      if (!res.ok) return res;
      updateExtDraft((cur) => ({
        ...cur,
        manifest: { ...cur.manifest, entry: res.workspace.entry },
        workspace: res.workspace,
        dirtyStructure: true,
      }));
      setTabStates((prev) => ({
        ...prev,
        [activeCtxKey]: migrateTabPaths(
          prev[activeCtxKey] ?? createEmptyTabState(),
          oldPath,
          res.newPath,
          isFolder,
        ),
      }));
      return { ok: true };
    },
    onMoveEntry: (sourcePath: string, targetFolder: string) => {
      if (!currentExtDraft) return { ok: false, error: 'No extension selected.' };
      const isFolder = currentExtDraft.workspace.folders.includes(sourcePath);
      const res = moveExtensionEntry(currentExtDraft.workspace, sourcePath, targetFolder);
      if (!res.ok) return res;
      updateExtDraft((cur) => ({
        ...cur,
        manifest: { ...cur.manifest, entry: res.workspace.entry },
        workspace: res.workspace,
        dirtyStructure: true,
      }));
      setTabStates((prev) => ({
        ...prev,
        [activeCtxKey]: migrateTabPaths(
          prev[activeCtxKey] ?? createEmptyTabState(),
          sourcePath,
          res.newPath,
          isFolder,
        ),
      }));
      return { ok: true };
    },
    onDeleteEntry: (path: string) => {
      if (!currentExtDraft) return;
      const isFolder = currentExtDraft.workspace.folders.includes(path);
      const nextWs = deleteExtensionEntry(currentExtDraft.workspace, path);
      updateExtDraft((cur) => ({
        ...cur,
        manifest: { ...cur.manifest, entry: nextWs.entry },
        workspace: nextWs,
        dirtyStructure: true,
      }));
      setTabStates((prev) => ({
        ...prev,
        [activeCtxKey]: removeTabPaths(
          prev[activeCtxKey] ?? createEmptyTabState(),
          path,
          isFolder,
        ),
      }));
    },
    onSetEntryFile: (path: string) => {
      updateExtDraft((cur) => ({
        ...cur,
        manifest: { ...cur.manifest, entry: path },
        workspace: { ...cur.workspace, entry: path },
        dirtyMeta: true,
      }));
    },
    onImportFiles: async (fileList: FileList, preservePaths: boolean) => {
      if (!currentExtDraft) return;
      const filesArr = Array.from(fileList);
      if (filesArr.length === 0) return;

      let stripPrefix = '';
      if (preservePaths && filesArr[0].webkitRelativePath) {
        const idx = filesArr[0].webkitRelativePath.indexOf('/');
        if (idx > 0) stripPrefix = filesArr[0].webkitRelativePath.slice(0, idx + 1);
      }

      let nextWs = currentExtDraft.workspace;
      let firstOpened: string | null = null;
      for (const file of filesArr) {
        let rel = preservePaths && file.webkitRelativePath ? file.webkitRelativePath : file.name;
        if (stripPrefix && rel.startsWith(stripPrefix)) {
          rel = rel.slice(stripPrefix.length);
        }
        const clean = normalizeWorkspacePath(rel);
        if (!clean || clean === 'manifest.json') continue;
        const content = await file.text();
        const res = createExtensionFile(nextWs, clean, { content, overwrite: true });
        if (res.ok) {
          nextWs = res.workspace;
          if (!firstOpened) firstOpened = res.path;
        }
      }
      updateExtDraft((cur) => ({
        ...cur,
        workspace: nextWs,
        dirtyStructure: true,
      }));
      if (firstOpened) {
        setShowExtMeta(false);
        setTabStates((prev) => ({
          ...prev,
          [activeCtxKey]: openStudioTab(prev[activeCtxKey] ?? createEmptyTabState(), firstOpened!),
        }));
      }
    },
  };

  if (!open) return null;

  // Determine dirty state & active file content
  const dirtyTextPaths = new Set(getDirtyTabPaths(activeTabState));
  const worldDirtyCount = getDirtyTabPaths(tabStates[WORLD_CTX_KEY] ?? createEmptyTabState()).length;

  const activeExtDirty =
    mode === 'extensions' && currentExtDraft
      ? dirtyTextPaths.size > 0 || currentExtDraft.dirtyMeta || currentExtDraft.dirtyStructure
      : false;

  const currentStatusRaw =
    mode === 'world'
      ? worldRuntime.status
      : creatingNewExt
        ? 'installed'
        : activeExt?.status ?? 'idle';
  const statusInfo = formatExecutionStateLabel(currentStatusRaw);

  const activeErrorMessage =
    mode === 'world'
      ? worldRuntime.status === 'failed'
        ? worldRuntime.errorMessage
        : null
      : activeExt?.status === 'failed'
        ? activeExt.errorMessage
        : null;
  const visibleError =
    activeErrorMessage && activeErrorMessage !== dismissedError ? activeErrorMessage : null;
  const parsedError = visibleError ? parseDiagnosticErrorLocation(visibleError) : {};

  // Resolve active editable file text & kind
  let activeWorldEntry = mode === 'world' && activeFilePath ? workspace.entries[activeFilePath] : undefined;
  let activeExtFile =
    mode === 'extensions' && currentExtDraft && activeFilePath
      ? currentExtDraft.workspace.files[activeFilePath]
      : undefined;

  const editorValue =
    mode === 'world'
      ? activeFilePath
        ? (activeTabState.drafts[activeFilePath] ?? activeWorldEntry?.content ?? '')
        : ''
      : activeFilePath
        ? (activeTabState.drafts[activeFilePath] ?? activeExtFile?.content ?? '')
        : '';

  const handleEditorChange = (nextVal: string) => {
    if (!activeFilePath) return;
    const savedVal =
      mode === 'world' ? (activeWorldEntry?.content ?? '') : (activeExtFile?.content ?? '');
    setTabStates((prev) => ({
      ...prev,
      [activeCtxKey]: updateTabDraft(
        prev[activeCtxKey] ?? createEmptyTabState(),
        activeFilePath,
        nextVal,
        savedVal,
      ),
    }));
  };

  const handleCloseTab = (path: string) => {
    setTabStates((prev) => ({
      ...prev,
      [activeCtxKey]: closeStudioTab(prev[activeCtxKey] ?? createEmptyTabState(), path),
    }));
  };

  const handleJumpToDiagnostic = () => {
    if (!parsedError.filePath) return;
    const targetPath = parsedError.filePath;
    if (mode === 'world' && workspace.entries[targetPath]?.type === 'file') {
      worldFileActions.onSelectFile(targetPath);
      if (parsedError.line) {
        setJumpTarget({ line: parsedError.line, token: Date.now() });
      }
    } else if (mode === 'extensions' && currentExtDraft?.workspace.files[targetPath]) {
      extFileActions.onSelectFile(targetPath);
      if (parsedError.line) {
        setJumpTarget({ line: parsedError.line, token: Date.now() });
      }
    }
  };

  const handleImportExtensionPackage = async (fileList: FileList) => {
    setExtActionStatus(null);
    const res = await onImportExtensionFiles(fileList);
    if (!res.ok) {
      setExtActionStatus({ ok: false, message: res.error ?? 'Import failed.' });
    } else {
      setCreatingNewExt(false);
      setExtActionStatus({ ok: true, message: 'Extension imported.' });
    }
  };

  // Container responsive sizing that adapts cleanly when mobile keyboard opens
  const { height: vvHeight, offsetTop: vvOffsetTop, keyboardOpen, compactHeight, isMobile } =
    viewportMetrics;

  const containerStyle: React.CSSProperties | undefined = fullScreen
    ? isMobile
      ? {
          position: 'fixed',
          top: `${vvOffsetTop}px`,
          left: 0,
          right: 0,
          height: `${vvHeight}px`,
          zIndex: 40,
        }
      : {
          position: 'fixed',
          inset: 0,
          zIndex: 40,
        }
    : isMobile
      ? {
          height: keyboardOpen
            ? `${Math.max(220, vvHeight - 48)}px`
            : compactHeight
              ? `${Math.max(220, Math.round(vvHeight * 0.72))}px`
              : '60dvh',
        }
      : undefined;

  const unconnectedExtensions = installedExtensions.filter(
    (e) => !connectedExtensions.some((c) => c.id === e.manifest.id),
  );

  const isWorldBusy =
    worldRuntime.status === 'initializing' || worldRuntime.status === 'stopping';
  const isWorldRunning = worldRuntime.status === 'running';
  const isExtBusy =
    activeExt?.status === 'initializing' || activeExt?.status === 'stopping';
  const isExtRunning = activeExt?.status === 'running';

  return (
    <aside
      data-testid="code-edit-studio"
      data-studio-mode={mode}
      data-fullscreen={fullScreen ? 'true' : 'false'}
      data-keyboard-open={keyboardOpen ? 'true' : 'false'}
      style={containerStyle}
      className={
        fullScreen
          ? 'bg-[#0d1017] flex flex-col overflow-hidden'
          : 'w-full md:w-[560px] lg:w-[680px] xl:w-[760px] shrink-0 bg-[#0d1017] border-t md:border-t-0 md:border-l border-white/10 flex flex-col min-h-0 overflow-hidden'
      }
    >
      {/* Top Studio Mode + Window Bar */}
      <div className="h-11 px-2.5 bg-[#111520] border-b border-white/[0.08] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1 min-w-0">
          <button
            type="button"
            data-testid="studio-explorer-toggle"
            onClick={() => setExplorerOpen((v) => !v)}
            aria-label="Toggle file explorer"
            aria-expanded={explorerOpen}
            title="Toggle Files"
            className={`min-h-[36px] min-w-[36px] md:min-h-[30px] md:min-w-[30px] rounded-sm flex items-center justify-center transition-colors ${
              explorerOpen
                ? 'bg-[#1f2737] text-white'
                : 'text-neutral-400 hover:text-white hover:bg-white/[0.06]'
            }`}
          >
            <PanelLeft className="w-4 h-4" />
          </button>

          <div className="flex items-center bg-[#090b10] border border-white/[0.08] rounded-sm p-0.5 shrink-0">
            <button
              type="button"
              data-testid="studio-mode-world"
              onClick={() => onChangeMode('world')}
              className={`min-h-[30px] md:min-h-[26px] px-2 sm:px-2.5 rounded-sm text-xs font-medium flex items-center gap-1.5 transition-colors shrink-0 ${
                mode === 'world'
                  ? 'bg-[#222a3a] text-white'
                  : 'text-neutral-400 hover:text-neutral-200'
              }`}
            >
              <FolderTree className="w-3.5 h-3.5 shrink-0" />
              <span>World</span>
              {worldDirtyCount > 0 && <span className="text-amber-400">*</span>}
            </button>
            <button
              type="button"
              data-testid="studio-mode-extensions"
              onClick={() => onChangeMode('extensions')}
              className={`min-h-[30px] md:min-h-[26px] px-2 sm:px-2.5 rounded-sm text-xs font-medium flex items-center gap-1.5 transition-colors shrink-0 ${
                mode === 'extensions'
                  ? 'bg-[#222a3a] text-white'
                  : 'text-neutral-400 hover:text-neutral-200'
              }`}
            >
              <Blocks className="w-3.5 h-3.5 shrink-0" />
              <span className="sm:hidden">Ext</span>
              <span className="hidden sm:inline">Extensions</span>
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {mode === 'world' && !compactHeight && (
            <button
              type="button"
              data-testid="studio-world-connections-btn"
              onClick={() => setShowConnectionsDrawer((v) => !v)}
              className={`min-h-[34px] md:min-h-[28px] px-2 rounded-sm text-[11px] font-medium border flex items-center gap-1 ${
                showConnectionsDrawer
                  ? 'bg-blue-600/20 border-blue-500/40 text-blue-200'
                  : 'bg-[#171c28] border-white/10 text-neutral-300 hover:text-white'
              }`}
              title="Connected Extensions"
            >
              <Blocks className="w-3 h-3" />
              <span className="hidden sm:inline">Connected</span>
              <span className="font-mono-tabular">{connectedExtensions.length}</span>
            </button>
          )}

          <button
            type="button"
            data-testid="extensions-list-btn"
            onClick={() => {
              if (mode !== 'extensions') {
                onChangeMode('extensions');
                setShowExtensionsList(true);
              } else {
                setShowExtensionsList((v) => !v);
              }
              setShowExtMeta(false);
              if (viewportMetrics.isMobile) {
                setExplorerOpen(false);
              }
            }}
            aria-label="Show extensions list"
            aria-expanded={mode === 'extensions' && showExtensionsList}
            title="Show Extensions List"
            className={`min-h-[34px] md:min-h-[28px] px-2 rounded-sm text-[11px] font-medium border flex items-center gap-1 ${
              mode === 'extensions' && showExtensionsList
                ? 'bg-blue-600 border-blue-500 text-white'
                : 'bg-[#171c28] border-white/10 text-neutral-200 hover:text-white hover:bg-[#222938]'
            }`}
          >
            <List className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden xs:inline sm:inline">Ext List</span>
            <span className="font-mono-tabular text-[10px] opacity-80">
              {installedExtensions.length}
            </span>
          </button>

          <button
            type="button"
            data-testid="studio-fullscreen-btn"
            onClick={() => setFullScreen((v) => !v)}
            aria-label={fullScreen ? 'Exit full screen editor' : 'Full screen editor'}
            title={fullScreen ? 'Dock Studio' : 'Full Screen Editor'}
            className="min-h-[36px] min-w-[36px] md:min-h-[30px] md:min-w-[30px] rounded-sm text-neutral-400 hover:text-white hover:bg-white/[0.06] flex items-center justify-center"
          >
            {fullScreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>

          <button
            type="button"
            data-testid="studio-close-btn"
            onClick={() => {
              setFullScreen(false);
              onClose();
            }}
            aria-label="Close Code & Edit Studio"
            className="min-h-[36px] min-w-[36px] md:min-h-[30px] md:min-w-[30px] rounded-sm text-neutral-400 hover:text-white hover:bg-white/[0.06] flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Extension Selector Bar (when in Extensions mode and not hidden by tight mobile keyboard) */}
      {mode === 'extensions' && !compactHeight && (
        <div className="px-2.5 py-1.5 bg-[#0f131b] border-b border-white/[0.07] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            {creatingNewExt ? (
              <span className="text-xs font-medium text-sky-300 truncate">
                New Extension: {currentExtDraft?.manifest.name ?? 'Custom'}
              </span>
            ) : (
              <div className="relative flex-1 max-w-[240px]">
                <select
                  data-testid="extension-selector"
                  aria-label="Select extension to edit"
                  value={activeExt?.manifest.id ?? ''}
                  onChange={(e) => {
                    setCreatingNewExt(false);
                    setShowExtMeta(false);
                    setShowExtensionsList(false);
                    setSelectedExtId(e.target.value || null);
                    setExtActionStatus(null);
                  }}
                  className="w-full appearance-none min-h-[36px] md:min-h-[28px] bg-[#090b10] border border-white/12 rounded-sm pl-2.5 pr-7 text-xs text-white focus:outline-none focus:border-blue-500"
                >
                  {installedExtensions.length === 0 ? (
                    <option value="">No extensions installed</option>
                  ) : (
                    installedExtensions.map((ext) => (
                      <option key={ext.manifest.id} value={ext.manifest.id}>
                        {ext.manifest.name} (v{ext.manifest.version}) — {ext.status}
                      </option>
                    ))
                  )}
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-neutral-400 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
              </div>
            )}

            {currentExtDraft && (
              <button
                type="button"
                data-testid="extension-meta-toggle"
                onClick={() => setShowExtMeta((v) => !v)}
                className={`min-h-[34px] md:min-h-[28px] px-2 rounded-sm text-[11px] border flex items-center gap-1 shrink-0 ${
                  showExtMeta
                    ? 'bg-[#222a3a] border-blue-500/40 text-white'
                    : 'bg-[#171c28] border-white/10 text-neutral-300 hover:text-white'
                }`}
              >
                <SlidersHorizontal className="w-3 h-3" />
                <span className="hidden sm:inline">Manifest</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              data-testid="new-extension-btn"
              onClick={startCreateNewExtension}
              className="min-h-[34px] md:min-h-[28px] px-2 rounded-sm bg-blue-600 hover:bg-blue-500 text-[11px] font-semibold text-white flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New</span>
            </button>
            <button
              type="button"
              onClick={() => extImportRef.current?.click()}
              title="Import Extension (.js or .novera-ext.json)"
              aria-label="Import extension files"
              className="min-h-[34px] min-w-[34px] md:min-h-[28px] md:min-w-[28px] rounded-sm bg-[#171c28] hover:bg-[#222938] border border-white/10 text-neutral-200 flex items-center justify-center"
            >
              <Upload className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => extFolderImportRef.current?.click()}
              title="Import Extension Folder"
              aria-label="Import extension folder"
              className="min-h-[34px] min-w-[34px] md:min-h-[28px] md:min-w-[28px] rounded-sm bg-[#171c28] hover:bg-[#222938] border border-white/10 text-neutral-200 flex items-center justify-center"
            >
              <FolderTree className="w-3.5 h-3.5" />
            </button>
            {activeExt && !creatingNewExt && (
              <>
                <button
                  type="button"
                  onClick={() => onExportExtension(activeExt.manifest.id)}
                  title="Export Extension Package"
                  aria-label="Export extension"
                  className="min-h-[34px] min-w-[34px] md:min-h-[28px] md:min-w-[28px] rounded-sm bg-[#171c28] hover:bg-[#222938] border border-white/10 text-neutral-200 flex items-center justify-center"
                >
                  <Download className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => void onRemoveExtension(activeExt.manifest.id)}
                  title="Remove Extension"
                  aria-label="Delete extension"
                  className="min-h-[34px] min-w-[34px] md:min-h-[28px] md:min-w-[28px] rounded-sm bg-red-950/50 hover:bg-red-900/70 border border-red-500/30 text-red-200 flex items-center justify-center"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </>
            )}
            <input
              ref={extImportRef}
              type="file"
              multiple
              accept=".js,.mjs,.json,.txt"
              onChange={(e) => {
                if (e.target.files?.length) void handleImportExtensionPackage(e.target.files);
                e.target.value = '';
              }}
              className="sr-only"
            />
            <input
              ref={extFolderImportRef}
              type="file"
              webkitdirectory=""
              multiple
              onChange={(e) => {
                if (e.target.files?.length) void handleImportExtensionPackage(e.target.files);
                e.target.value = '';
              }}
              className="sr-only"
            />
          </div>
        </div>
      )}

      {/* Optional World Connected Extensions Drawer */}
      {mode === 'world' && showConnectionsDrawer && !compactHeight && (
        <div className="px-3 py-2.5 bg-[#10141e] border-b border-white/[0.08] space-y-2 shrink-0 max-h-48 overflow-y-auto">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-neutral-300">
              World Extension Connections (Referenced, Not Copied)
            </span>
            {unconnectedExtensions.length > 0 && (
              <select
                aria-label="Connect installed extension to world"
                defaultValue=""
                onChange={(e) => {
                  const id = e.target.value;
                  if (id) void onConnectExtension(id, true);
                  e.target.value = '';
                }}
                className="min-h-[28px] bg-[#090b10] border border-white/15 rounded-sm px-2 text-[11px] text-neutral-100"
              >
                <option value="">+ Connect extension...</option>
                {unconnectedExtensions.map((ext) => (
                  <option key={ext.manifest.id} value={ext.manifest.id}>
                    {ext.manifest.name} (v{ext.manifest.version})
                  </option>
                ))}
              </select>
            )}
          </div>

          {connectedExtensions.length === 0 ? (
            <p className="text-[11px] text-neutral-400">
              No extensions connected to this world. Create or import extensions in the Extensions tab.
            </p>
          ) : (
            <div className="space-y-1">
              {connectedExtensions.map((conn) => {
                const live = installedExtensions.find((e) => e.manifest.id === conn.id);
                const isRunning = live?.status === 'running' && conn.enabled;
                const st = formatExecutionStateLabel(live?.status ?? (conn.enabled ? 'running' : 'disabled'));
                return (
                  <div
                    key={conn.id}
                    className="flex items-center justify-between gap-2 bg-[#0b0e15] border border-white/[0.06] rounded-sm px-2.5 py-1.5"
                  >
                    <div className="min-w-0 flex items-center gap-2">
                      <span className="text-xs font-medium text-neutral-100 truncate">
                        {live?.manifest.name ?? conn.id}
                      </span>
                      <span className={`text-[11px] font-mono-tabular ${st.colorClass}`}>
                        {st.label}
                      </span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {live && live.versions.length > 1 && (
                        <select
                          aria-label={`Version for ${live.manifest.name}`}
                          value={live.manifest.version}
                          onChange={(e) => void onSwitchConnectedVersion(conn.id, e.target.value)}
                          className="min-h-[26px] bg-[#161b26] border border-white/10 rounded-sm px-1.5 text-[11px] font-mono-tabular text-neutral-200"
                        >
                          {live.versions.map((v) => (
                            <option key={v.version} value={v.version}>
                              v{v.version}
                            </option>
                          ))}
                        </select>
                      )}
                      {live && (
                        <button
                          type="button"
                          onClick={() => {
                            setCreatingNewExt(false);
                            setSelectedExtId(conn.id);
                            onChangeMode('extensions');
                          }}
                          className="min-h-[26px] px-2 rounded-sm bg-[#181d29] hover:bg-[#232b3d] text-[11px] text-neutral-200"
                        >
                          Edit
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void onToggleConnectedExtension(conn.id, !isRunning)}
                        className={`min-h-[26px] px-2 rounded-sm text-[11px] font-medium ${
                          isRunning
                            ? 'bg-amber-950/60 text-amber-200 border border-amber-500/30'
                            : 'bg-blue-600 text-white'
                        }`}
                      >
                        {isRunning ? 'Stop' : 'Run'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void onDisconnectExtension(conn.id)}
                        title="Disconnect from world"
                        aria-label={`Disconnect ${conn.id}`}
                        className="min-h-[26px] min-w-[26px] rounded-sm text-neutral-400 hover:text-red-300 flex items-center justify-center"
                      >
                        <Unplug className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Contextual Execution & Save Bar */}
      <div className="px-2.5 py-1.5 bg-[#121622] border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-1.5 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span
            data-testid="studio-execution-status"
            className={`text-[11px] font-mono-tabular font-semibold uppercase tracking-wide ${statusInfo.colorClass}`}
          >
            {statusInfo.label}
          </span>
          {mode === 'world' && worldRuntime.status === 'initializing' && worldRuntime.loadingStage && (
            <span className="text-[11px] text-neutral-400 truncate max-w-[160px]">
              {worldRuntime.loadingStage}
            </span>
          )}
          {mode === 'world' && worldRuntime.entryFile && !compactHeight && (
            <span className="text-[11px] font-mono-tabular text-neutral-500 truncate hidden sm:inline">
              {worldRuntime.entryFile}
            </span>
          )}
          {mode === 'extensions' && currentExtDraft && !compactHeight && (
            <span className="text-[11px] font-mono-tabular text-neutral-500 truncate hidden sm:inline">
              {currentExtDraft.manifest.entry}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {mode === 'world' ? (
            <>
              <button
                type="button"
                data-testid="world-save-btn"
                onClick={() => handleSaveWorldDrafts()}
                disabled={worldDirtyCount === 0}
                className="min-h-[38px] md:min-h-[28px] px-2.5 rounded-sm bg-[#191f2d] hover:bg-[#232b3e] disabled:opacity-45 border border-white/10 text-xs font-medium text-neutral-100 flex items-center gap-1.5"
              >
                <Save className="w-3.5 h-3.5" />
                <span>Save{worldDirtyCount > 0 ? ` (${worldDirtyCount})` : ''}</span>
              </button>

              <button
                type="button"
                data-testid="world-run-btn"
                onClick={() => void handleSaveAndRunWorld()}
                disabled={!workspace.entryFile}
                className="min-h-[38px] md:min-h-[28px] px-3 rounded-sm bg-blue-600 hover:bg-blue-500 disabled:opacity-45 text-xs font-semibold text-white flex items-center gap-1.5"
              >
                {isWorldRunning || isWorldBusy ? (
                  <RotateCw className="w-3.5 h-3.5" />
                ) : (
                  <Play className="w-3.5 h-3.5" />
                )}
                <span>{isWorldRunning ? 'Reload' : 'Run'}</span>
              </button>

              {(isWorldRunning || isWorldBusy) && (
                <button
                  type="button"
                  data-testid="world-stop-btn"
                  onClick={() => void onStopWorld()}
                  className="min-h-[38px] md:min-h-[28px] px-2.5 rounded-sm bg-red-950/70 hover:bg-red-900/80 border border-red-500/35 text-xs font-semibold text-red-100 flex items-center gap-1.5"
                >
                  <Square className="w-3 h-3" />
                  <span>Stop</span>
                </button>
              )}
            </>
          ) : currentExtDraft ? (
            <>
              <button
                type="button"
                data-testid="ext-save-btn"
                onClick={() => void handleSaveExtensionAction({ runAfter: false, saveVersion: false })}
                disabled={!activeExtDirty && !creatingNewExt}
                className="min-h-[38px] md:min-h-[28px] px-2.5 rounded-sm bg-[#191f2d] hover:bg-[#232b3e] disabled:opacity-45 border border-white/10 text-xs font-medium text-neutral-100 flex items-center gap-1.5"
              >
                <Save className="w-3.5 h-3.5" />
                <span>Save</span>
              </button>

              <button
                type="button"
                data-testid="ext-run-btn"
                onClick={() => {
                  if (activeExtDirty || creatingNewExt || !activeExt) {
                    void handleSaveExtensionAction({ runAfter: true, saveVersion: false });
                  } else if (isExtRunning) {
                    void onReloadExtension(activeExt.manifest.id);
                  } else {
                    void onActivateExtension(activeExt.manifest.id);
                  }
                }}
                className="min-h-[38px] md:min-h-[28px] px-3 rounded-sm bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white flex items-center gap-1.5"
              >
                {isExtRunning || isExtBusy ? (
                  <RotateCw className="w-3.5 h-3.5" />
                ) : (
                  <Play className="w-3.5 h-3.5" />
                )}
                <span>{isExtRunning ? 'Reload' : 'Run'}</span>
              </button>

              {(isExtRunning || isExtBusy) && activeExt && (
                <button
                  type="button"
                  data-testid="ext-stop-btn"
                  onClick={() => void onDisableExtension(activeExt.manifest.id)}
                  className="min-h-[38px] md:min-h-[28px] px-2.5 rounded-sm bg-red-950/70 hover:bg-red-900/80 border border-red-500/35 text-xs font-semibold text-red-100 flex items-center gap-1.5"
                >
                  <Square className="w-3 h-3" />
                  <span>Stop</span>
                </button>
              )}
            </>
          ) : null}
        </div>
      </div>

      {/* Diagnostic Error Banner (clickable to jump to file & line) */}
      {visibleError && (
        <div
          data-testid="studio-error-banner"
          className="px-3 py-2 bg-red-950/75 border-b border-red-500/35 text-xs text-red-200 flex items-start justify-between gap-2 shrink-0"
        >
          <button
            type="button"
            onClick={handleJumpToDiagnostic}
            className="text-left font-mono-tabular leading-relaxed hover:underline flex-1 min-w-0 break-words"
          >
            {visibleError}
          </button>
          <button
            type="button"
            onClick={() => setDismissedError(visibleError)}
            aria-label="Dismiss error"
            className="text-red-300 hover:text-white shrink-0 p-0.5"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {extActionStatus && mode === 'extensions' && (
        <div
          className={`px-3 py-1.5 border-b text-xs flex items-center justify-between gap-2 shrink-0 ${
            extActionStatus.ok
              ? 'bg-emerald-950/55 border-emerald-500/30 text-emerald-200'
              : 'bg-red-950/65 border-red-500/35 text-red-200'
          }`}
        >
          <span className="truncate">{extActionStatus.message}</span>
          <button
            type="button"
            onClick={() => setExtActionStatus(null)}
            className="opacity-75 hover:opacity-100 shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main Studio Body: Explorer Drawer + Open File Tabs + Editor / Manifest / Preview */}
      <div className="flex-1 flex min-h-0 relative overflow-hidden">
        {/* Mobile backdrop when slide-over explorer is open */}
        {explorerOpen && isMobile && (
          <div
            onClick={() => setExplorerOpen(false)}
            className="absolute inset-0 z-20 bg-black/55 md:hidden"
          />
        )}

        {/* File Explorer (Collapsible rail on desktop, slide-over drawer on mobile) */}
        {explorerOpen && (mode === 'world' || currentExtDraft) && (
          <div
            className={
              isMobile
                ? 'absolute inset-y-0 left-0 w-72 max-w-[84vw] z-30 shadow-2xl'
                : 'w-60 shrink-0 h-full'
            }
          >
            {mode === 'world' ? (
              <FileExplorerDrawer
                title="Files"
                tree={worldTree}
                folders={worldFolders}
                entryFile={workspace.entryFile}
                activeFilePath={activeFilePath}
                dirtyPaths={dirtyTextPaths}
                onSelectFile={worldFileActions.onSelectFile}
                onCreateFile={worldFileActions.onCreateFile}
                onCreateFolder={worldFileActions.onCreateFolder}
                onRenameEntry={worldFileActions.onRenameEntry}
                onMoveEntry={worldFileActions.onMoveEntry}
                onDeleteEntry={worldFileActions.onDeleteEntry}
                onSetEntryFile={worldFileActions.onSetEntryFile}
                onImportFiles={worldFileActions.onImportFiles}
                onCloseMobile={isMobile ? () => setExplorerOpen(false) : undefined}
              />
            ) : currentExtDraft ? (
              <FileExplorerDrawer
                title="Files"
                tree={extTree}
                folders={extFolders}
                entryFile={currentExtDraft.workspace.entry}
                activeFilePath={activeFilePath}
                dirtyPaths={dirtyTextPaths}
                onSelectFile={extFileActions.onSelectFile}
                onCreateFile={extFileActions.onCreateFile}
                onCreateFolder={extFileActions.onCreateFolder}
                onRenameEntry={extFileActions.onRenameEntry}
                onMoveEntry={extFileActions.onMoveEntry}
                onDeleteEntry={extFileActions.onDeleteEntry}
                onSetEntryFile={extFileActions.onSetEntryFile}
                onImportFiles={extFileActions.onImportFiles}
                onCloseMobile={isMobile ? () => setExplorerOpen(false) : undefined}
              />
            ) : null}
          </div>
        )}

        {/* Editor Column */}
        <div className="flex-1 flex flex-col min-w-0 min-h-0 bg-[#090b10]">
          {/* Horizontal Scrollable Open Tabs Bar */}
          {(mode === 'world' || currentExtDraft) && (
            <div
              data-testid="studio-tab-bar"
              className="h-9 bg-[#0e1118] border-b border-white/[0.08] flex items-center overflow-x-auto shrink-0"
            >
              {activeTabState.openTabs.length === 0 ? (
                <span className="px-3 text-[11px] text-neutral-500">
                  Select a file from the explorer
                </span>
              ) : (
                activeTabState.openTabs.map((tabPath) => {
                  const isActive = tabPath === activeFilePath && !showExtMeta;
                  const dirty = isTabDirty(activeTabState, tabPath);
                  const baseName = tabPath.split('/').pop() ?? tabPath;
                  return (
                    <div
                      key={tabPath}
                      className={`group h-full flex items-center border-r border-white/[0.06] shrink-0 ${
                        isActive
                          ? 'bg-[#090b10] text-white border-t-2 border-t-blue-500'
                          : 'bg-[#121621] text-neutral-400 hover:text-neutral-200'
                      }`}
                    >
                      <button
                        type="button"
                        data-testid={`studio-tab-${tabPath}`}
                        onClick={() => {
                          setShowExtMeta(false);
                          setTabStates((prev) => ({
                            ...prev,
                            [activeCtxKey]: openStudioTab(
                              prev[activeCtxKey] ?? createEmptyTabState(),
                              tabPath,
                            ),
                          }));
                        }}
                        title={tabPath}
                        className="h-full pl-3 pr-1.5 flex items-center gap-1.5 text-xs font-mono-tabular"
                      >
                        <FileCode2 className="w-3 h-3 text-sky-400/80 shrink-0" />
                        <span className="max-w-[140px] truncate">{baseName}</span>
                        {dirty && (
                          <span
                            className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0"
                            title="Unsaved changes"
                          />
                        )}
                      </button>
                      <button
                        type="button"
                        data-testid={`studio-tab-close-${tabPath}`}
                        onClick={() => handleCloseTab(tabPath)}
                        aria-label={`Close ${tabPath}`}
                        className="h-full px-1.5 text-neutral-500 hover:text-white flex items-center justify-center"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* Extensions List Drawer */}
          {mode === 'extensions' && showExtensionsList ? (
            <div
              data-testid="extensions-list-drawer"
              className="flex-1 overflow-y-auto p-3 sm:p-4 bg-[#0b0e15] space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] pb-2.5">
                <div>
                  <h3 className="text-xs font-semibold text-white uppercase tracking-wider">
                    Installed Extensions ({installedExtensions.length})
                  </h3>
                  <p className="text-[11px] text-neutral-400">
                    Select an extension to edit its files, run/stop it independently, or connect it to the world.
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={startCreateNewExtension}
                    className="min-h-[34px] md:min-h-[28px] px-2.5 rounded-sm bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>New</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => extImportRef.current?.click()}
                    className="min-h-[34px] md:min-h-[28px] px-2.5 rounded-sm bg-[#171c28] hover:bg-[#222938] border border-white/10 text-xs text-neutral-200 flex items-center gap-1"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>Import</span>
                  </button>
                  {currentExtDraft && (
                    <button
                      type="button"
                      onClick={() => setShowExtensionsList(false)}
                      className="min-h-[34px] md:min-h-[28px] px-2.5 rounded-sm bg-[#171c28] hover:bg-[#222938] border border-white/10 text-xs text-neutral-200"
                    >
                      Editor
                    </button>
                  )}
                </div>
              </div>

              {installedExtensions.length === 0 ? (
                <div className="py-10 text-center space-y-2.5">
                  <Blocks className="w-7 h-7 text-neutral-500 mx-auto" />
                  <p className="text-xs text-neutral-300 font-medium">No extensions installed yet</p>
                  <p className="text-[11px] text-neutral-500">
                    Create a new multi-file extension or import existing .js / .novera-ext.json files.
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  {installedExtensions.map((ext) => {
                    const isSelected = !creatingNewExt && activeExt?.manifest.id === ext.manifest.id;
                    const isRunning = ext.status === 'running' || ext.status === 'initializing';
                    const isConnected = connectedExtensions.some((c) => c.id === ext.manifest.id);
                    const st = formatExecutionStateLabel(ext.status);
                    return (
                      <div
                        key={ext.manifest.id}
                        className={`rounded-sm border p-2.5 space-y-2 ${
                          isSelected
                            ? 'bg-[#121826] border-blue-500/45'
                            : 'bg-[#0f131c] border-white/[0.08]'
                        }`}
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setCreatingNewExt(false);
                              setSelectedExtId(ext.manifest.id);
                              setShowExtMeta(false);
                              setShowExtensionsList(false);
                              setExtActionStatus(null);
                            }}
                            className="text-left min-w-0 flex-1"
                          >
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-xs font-semibold text-white truncate">
                                {ext.manifest.name}
                              </span>
                              <span className="text-[11px] font-mono-tabular text-neutral-400">
                                v{ext.manifest.version}
                              </span>
                              <span className={`text-[11px] font-mono-tabular font-semibold ${st.colorClass}`}>
                                {st.label}
                              </span>
                            </div>
                            <p className="text-[11px] font-mono-tabular text-neutral-500 truncate mt-0.5">
                              {ext.manifest.id} · {Object.keys(ext.files).length} file(s)
                            </p>
                          </button>

                          <div className="flex flex-wrap items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setCreatingNewExt(false);
                                setSelectedExtId(ext.manifest.id);
                                setShowExtMeta(false);
                                setShowExtensionsList(false);
                              }}
                              className="min-h-[32px] md:min-h-[26px] px-2.5 rounded-sm bg-[#1a2130] hover:bg-[#242e42] border border-white/10 text-[11px] font-medium text-neutral-100"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void (isRunning
                                  ? onDisableExtension(ext.manifest.id)
                                  : onActivateExtension(ext.manifest.id))
                              }
                              className={`min-h-[32px] md:min-h-[26px] px-2.5 rounded-sm text-[11px] font-semibold ${
                                isRunning
                                  ? 'bg-red-950/70 hover:bg-red-900/80 border border-red-500/35 text-red-100'
                                  : 'bg-blue-600 hover:bg-blue-500 text-white'
                              }`}
                            >
                              {isRunning ? 'Stop' : 'Run'}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void (isConnected
                                  ? onDisconnectExtension(ext.manifest.id)
                                  : onConnectExtension(ext.manifest.id, false))
                              }
                              title={isConnected ? 'Disconnect from World' : 'Connect to World'}
                              className={`min-h-[32px] md:min-h-[26px] px-2 rounded-sm border text-[11px] ${
                                isConnected
                                  ? 'bg-emerald-950/50 border-emerald-500/35 text-emerald-200'
                                  : 'bg-[#171c28] border-white/10 text-neutral-300 hover:text-white'
                              }`}
                            >
                              {isConnected ? 'Connected' : 'Connect'}
                            </button>
                            <button
                              type="button"
                              onClick={() => void onRemoveExtension(ext.manifest.id)}
                              aria-label={`Delete ${ext.manifest.name}`}
                              className="min-h-[32px] min-w-[32px] md:min-h-[26px] md:min-w-[26px] rounded-sm bg-red-950/40 hover:bg-red-900/70 border border-red-500/25 text-red-200 flex items-center justify-center"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>

                        {ext.status === 'failed' && ext.errorMessage && (
                          <p className="text-[11px] font-mono-tabular text-red-300 bg-red-950/40 border border-red-500/25 rounded-sm px-2 py-1 break-words">
                            {ext.errorMessage}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : mode === 'extensions' && showExtMeta && currentExtDraft ? (
            <div className="flex-1 overflow-y-auto p-4 bg-[#0b0e15] space-y-4">
              <div className="flex items-center justify-between border-b border-white/[0.08] pb-2">
                <h3 className="text-xs font-semibold text-white uppercase tracking-wider">
                  Extension Manifest &amp; Versions
                </h3>
                <button
                  type="button"
                  onClick={() => setShowExtMeta(false)}
                  className="min-h-[30px] px-2.5 rounded-sm bg-[#171c28] text-xs text-neutral-200"
                >
                  Back to Code
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">Extension ID</label>
                  <input
                    type="text"
                    value={currentExtDraft.manifest.id}
                    disabled={!creatingNewExt}
                    onChange={(e) => {
                      const val = e.target.value;
                      updateExtDraft((cur) => ({
                        ...cur,
                        manifest: { ...cur.manifest, id: val },
                        dirtyMeta: true,
                      }));
                    }}
                    className="w-full min-h-[38px] bg-[#090b10] border border-white/12 disabled:opacity-60 rounded-sm px-2.5 text-xs font-mono-tabular text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">Name</label>
                  <input
                    type="text"
                    value={currentExtDraft.manifest.name}
                    onChange={(e) => {
                      const val = e.target.value;
                      updateExtDraft((cur) => ({
                        ...cur,
                        manifest: { ...cur.manifest, name: val },
                        dirtyMeta: true,
                      }));
                    }}
                    className="w-full min-h-[38px] bg-[#090b10] border border-white/12 rounded-sm px-2.5 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">Version</label>
                  <input
                    type="text"
                    value={currentExtDraft.manifest.version}
                    onChange={(e) => {
                      const val = e.target.value;
                      updateExtDraft((cur) => ({
                        ...cur,
                        manifest: { ...cur.manifest, version: val },
                        dirtyMeta: true,
                      }));
                    }}
                    className="w-full min-h-[38px] bg-[#090b10] border border-white/12 rounded-sm px-2.5 text-xs font-mono-tabular text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">Entry File</label>
                  <select
                    value={currentExtDraft.workspace.entry}
                    onChange={(e) => extFileActions.onSetEntryFile(e.target.value)}
                    className="w-full min-h-[38px] bg-[#090b10] border border-white/12 rounded-sm px-2.5 text-xs font-mono-tabular text-white"
                  >
                    {getExtensionEntryCandidates(currentExtDraft.workspace).map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[11px] text-neutral-400 mb-1">Description</label>
                <input
                  type="text"
                  value={currentExtDraft.manifest.description}
                  onChange={(e) => {
                    const val = e.target.value;
                    updateExtDraft((cur) => ({
                      ...cur,
                      manifest: { ...cur.manifest, description: val },
                      dirtyMeta: true,
                    }));
                  }}
                  className="w-full min-h-[38px] bg-[#090b10] border border-white/12 rounded-sm px-2.5 text-xs text-white"
                />
              </div>

              {!creatingNewExt && activeExt && (
                <div className="pt-2 border-t border-white/[0.08] flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] text-neutral-400">Saved Snapshots:</span>
                    <select
                      value={activeExt.manifest.version}
                      onChange={(e) =>
                        void onSwitchConnectedVersion(activeExt.manifest.id, e.target.value)
                      }
                      className="min-h-[32px] bg-[#090b10] border border-white/12 rounded-sm px-2 text-xs font-mono-tabular text-white"
                    >
                      {activeExt.versions.map((v) => (
                        <option key={v.version} value={v.version}>
                          v{v.version}
                        </option>
                      ))}
                    </select>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      void handleSaveExtensionAction({ runAfter: false, saveVersion: true })
                    }
                    className="min-h-[34px] px-3 rounded-sm bg-[#1c2333] hover:bg-[#252e42] border border-white/10 text-xs font-medium text-white"
                  >
                    Save Version Snapshot
                  </button>
                </div>
              )}
            </div>
          ) : mode === 'extensions' && !currentExtDraft ? (
            /* Empty Extension Library State */
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-3">
              <Blocks className="w-8 h-8 text-neutral-500" />
              <div className="space-y-1 max-w-xs">
                <p className="text-sm font-semibold text-neutral-100">No Extension Selected</p>
                <p className="text-xs text-neutral-400">
                  Create a multi-file, multi-folder Three.js extension or import one from your device.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={startCreateNewExtension}
                  className="min-h-[40px] px-4 rounded-sm bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white"
                >
                  New Extension
                </button>
                <button
                  type="button"
                  onClick={() => extImportRef.current?.click()}
                  className="min-h-[40px] px-4 rounded-sm bg-[#171c28] hover:bg-[#202738] border border-white/10 text-xs font-medium text-neutral-100"
                >
                  Import Files
                </button>
              </div>
            </div>
          ) : mode === 'world' && activeWorldEntry && !isCodeEditableEntry(activeWorldEntry) ? (
            <AssetPreviewPane entry={activeWorldEntry} />
          ) : (mode === 'world' && activeWorldEntry) ||
            (mode === 'extensions' && activeExtFile) ? (
            <CodeEditor
              value={editorValue}
              onChange={handleEditorChange}
              kind={
                mode === 'world'
                  ? inferFileKind(activeWorldEntry!.path)
                  : activeExtFile!.kind
              }
              fileName={activeFilePath ?? ''}
              isDirty={activeFilePath ? dirtyTextPaths.has(activeFilePath) : false}
              compactMode={compactHeight}
              jumpToLine={jumpTarget}
              testId={mode === 'world' ? 'world-code-editor' : 'ext-code-editor'}
            />
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-3">
              <FileCode2 className="w-7 h-7 text-neutral-500" />
              <div className="space-y-1 max-w-xs">
                <p className="text-xs font-semibold text-neutral-200">
                  {mode === 'world' ? 'World Workspace Empty' : 'No File Open'}
                </p>
                <p className="text-xs text-neutral-400">
                  Create a file (e.g. main.js) or open the file explorer to start coding.
                </p>
              </div>
              <div className="flex items-center gap-2">
                {mode === 'world' && Object.keys(workspace.entries).length === 0 && (
                  <button
                    type="button"
                    data-testid="world-create-starter-btn"
                    onClick={() => worldFileActions.onCreateFile('main.js')}
                    className="min-h-[40px] px-3.5 rounded-sm bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white"
                  >
                    Create main.js
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setExplorerOpen(true)}
                  className="min-h-[40px] px-3.5 rounded-sm bg-[#171c28] hover:bg-[#202738] border border-white/10 text-xs font-medium text-neutral-100"
                >
                  Open Files
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
