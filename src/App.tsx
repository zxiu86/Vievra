import { useCallback, useEffect, useRef, useState } from 'react';
import { NoveraViewport } from './core/runtime/NoveraViewport';
import type {
  AppSettings,
  ProjectDocument,
  ProjectExtensionState,
  WorldWorkspaceData,
} from './core/types';
import { ExtensionManager } from './extensions/ExtensionManager';
import { importExtensionFromFileList } from './extensions/ExtensionRunner';
import { ExtensionStorage } from './extensions/ExtensionStorage';
import type {
  ExtensionFile,
  ExtensionManifest,
  ExtensionRecord,
  StoredExtension,
} from './extensions/ExtensionTypes';
import {
  createEmptyProjectDocument,
  migrateAndNormalizeProject,
} from './persistence/ProjectSchema';
import { ProjectStorage } from './persistence/ProjectStorage';
import { CodeEditStudio, type StudioMode } from './ui/CodeEditStudio';
import { ProjectModal } from './ui/ProjectModal';
import { SettingsModal } from './ui/SettingsModal';
import { TopBar } from './ui/TopBar';
import {
  WORLD_RUNTIME_OWNER_ID,
  WorldRuntimeManager,
  type WorldRuntimeState,
} from './world/WorldRunner';

export default function App() {
  const viewportMountRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<NoveraViewport | null>(null);
  const extManagerRef = useRef<ExtensionManager | null>(null);
  const worldRuntimeRef = useRef<WorldRuntimeManager | null>(null);
  const extStorageRef = useRef(new ExtensionStorage());
  const projectStorageRef = useRef(new ProjectStorage());

  const [currentProject, setCurrentProject] = useState<ProjectDocument>(() =>
    createEmptyProjectDocument('Untitled World'),
  );
  const currentProjectRef = useRef<ProjectDocument>(currentProject);
  currentProjectRef.current = currentProject;

  const [settings, setSettings] = useState<AppSettings>({ showReferenceGrid: false });
  const settingsRef = useRef<AppSettings>(settings);
  settingsRef.current = settings;

  const [extensions, setExtensions] = useState<ExtensionRecord[]>([]);
  const [worldRuntimeState, setWorldRuntimeState] = useState<WorldRuntimeState>({
    status: 'idle',
    entryFile: null,
  });
  const [objectCount, setObjectCount] = useState(0);
  const [saveStatus, setSaveStatus] = useState<'saved' | 'dirty' | 'saving'>('saved');

  const [studioOpen, setStudioOpen] = useState(false);
  const [studioMode, setStudioMode] = useState<StudioMode>('world');
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const autosaveTimerRef = useRef<number | null>(null);
  const hydratingRef = useRef(true);

  const captureProjectDocument = useCallback((includeExtensions = false): ProjectDocument => {
    const vp = viewportRef.current;
    const em = extManagerRef.current;
    const wr = worldRuntimeRef.current;
    const base = currentProjectRef.current;

    const skipOwnerIds = em ? em.getActiveExtensionIds() : new Set<string>();
    const worldStatus = wr?.getState().status;
    if (wr && (worldStatus === 'running' || worldStatus === 'initializing')) {
      skipOwnerIds.add(WORLD_RUNTIME_OWNER_ID);
    }

    const worldState = vp
      ? vp.exportWorldState({
          skipActiveExtensionObjects: !includeExtensions,
          activeExtensionIds: skipOwnerIds,
        })
      : { sceneBackground: null, sceneFog: null, sceneObjects: [] };
    const camera = vp ? vp.getCameraPose() : base.camera;

    const extensionStates: ProjectExtensionState[] = base.extensionStates.map((conn) => {
      const live = em?.getExtension(conn.id);
      if (!live) return { ...conn };
      return {
        id: conn.id,
        version: live.manifest.version,
        enabled: live.status === 'running' || live.status === 'initializing',
      };
    });

    let embeddedExtensions: StoredExtension[] | undefined;
    if (includeExtensions && em) {
      embeddedExtensions = extensionStates
        .map((conn) => em.toStoredPackage(conn.id))
        .filter((pkg): pkg is StoredExtension => pkg !== null);
    }

    return migrateAndNormalizeProject({
      ...base,
      updatedAt: new Date().toISOString(),
      camera,
      sceneBackground: worldState.sceneBackground,
      sceneFog: worldState.sceneFog,
      sceneObjects: worldState.sceneObjects,
      workspace: base.workspace,
      extensionStates,
      embeddedExtensions,
      settings: { ...settingsRef.current },
    });
  }, []);

  const persistCurrentProject = useCallback(
    async (reason: 'autosave' | 'manual' = 'autosave') => {
      setSaveStatus('saving');
      const doc = captureProjectDocument(reason === 'manual');
      setCurrentProject(doc);
      currentProjectRef.current = doc;
      await projectStorageRef.current.saveProject(doc);
      if (reason === 'manual') {
        await projectStorageRef.current.saveBackup(doc, 'manual');
      }
      setSaveStatus('saved');
    },
    [captureProjectDocument],
  );

  const scheduleAutosave = useCallback(() => {
    if (hydratingRef.current) return;
    setSaveStatus('dirty');
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
    }
    autosaveTimerRef.current = window.setTimeout(() => {
      autosaveTimerRef.current = null;
      void persistCurrentProject('autosave');
    }, 900);
  }, [persistCurrentProject]);

  const upsertConnectedExtensionState = useCallback(
    (id: string, version: string, enabled: boolean) => {
      const prev = currentProjectRef.current;
      const idx = prev.extensionStates.findIndex((e) => e.id === id);
      const nextStates = prev.extensionStates.slice();
      if (idx >= 0) {
        nextStates[idx] = { id, version, enabled };
      } else {
        nextStates.push({ id, version, enabled });
      }
      const nextDoc = { ...prev, extensionStates: nextStates };
      currentProjectRef.current = nextDoc;
      setCurrentProject(nextDoc);
    },
    [],
  );

  useEffect(() => {
    const container = viewportMountRef.current;
    if (!container) return;

    let disposed = false;
    hydratingRef.current = true;

    const viewport = new NoveraViewport(container, { showReferenceGrid: false });
    const extManager = new ExtensionManager(viewport);
    const worldRuntime = new WorldRuntimeManager(viewport);

    viewportRef.current = viewport;
    extManagerRef.current = extManager;
    worldRuntimeRef.current = worldRuntime;

    let countRafId = 0;
    const syncObjectCount = () => {
      if (disposed || countRafId !== 0) return;
      countRafId = requestAnimationFrame(() => {
        countRafId = 0;
        if (disposed) return;
        setObjectCount(viewport.getUserObjectCount());
        scheduleAutosave();
      });
    };

    const onChildAdded = (ev: { child?: { userData?: Record<string, unknown> } }) => {
      if (ev.child?.userData?.__noveraCoreHelper) return;
      syncObjectCount();
    };
    const onChildRemoved = (ev: { child?: { userData?: Record<string, unknown> } }) => {
      if (ev.child?.userData?.__noveraCoreHelper) return;
      syncObjectCount();
    };
    viewport.scene.addEventListener('childadded', onChildAdded);
    viewport.scene.addEventListener('childremoved', onChildRemoved);

    const onControlsEnd = () => {
      scheduleAutosave();
    };
    viewport.controls.addEventListener('end', onControlsEnd);

    const unsubExt = extManager.events.on('extensions:changed', (list) => {
      if (disposed) return;
      setExtensions(list);
    });
    const unsubWorld = worldRuntime.events.on('world:status', (st) => {
      if (disposed) return;
      setWorldRuntimeState(st);
    });

    const hydrate = async () => {
      try {
        const storedExts = await extStorageRef.current.listAll();
        if (disposed) return;

        for (const pkg of storedExts) {
          extManager.installOrReplace(pkg);
        }

        const compactAutosave = projectStorageRef.current.loadLastAutosave();
        if (disposed) return;

        const idbAutosave = compactAutosave
          ? await projectStorageRef.current.loadProject(compactAutosave.id)
          : null;
        if (disposed) return;

        const lastAutosave = idbAutosave ?? compactAutosave;

        if (lastAutosave) {
          const nextSettings = { ...lastAutosave.settings };
          setSettings(nextSettings);
          settingsRef.current = nextSettings;
          viewport.applySettings(nextSettings);
          viewport.setCameraPose(
            lastAutosave.camera.position,
            lastAutosave.camera.target,
            lastAutosave.camera.fov,
          );

          let resolvedStates = lastAutosave.extensionStates;
          const enabledSet = new Set<string>();
          if (resolvedStates.length > 0) {
            for (const st of resolvedStates) {
              if (st.enabled && extManager.getExtension(st.id)) {
                enabledSet.add(st.id);
              }
            }
          } else {
            // Backwards compatibility for legacy projects saved without extensionStates
            resolvedStates = storedExts
              .filter((pkg) => pkg.enabled)
              .map((pkg) => ({
                id: pkg.manifest.id,
                version: pkg.manifest.version,
                enabled: true,
              }));
            for (const st of resolvedStates) enabledSet.add(st.id);
          }

          const skipIds = new Set<string>(enabledSet);
          if (
            lastAutosave.workspace.entryFile &&
            lastAutosave.workspace.entries[lastAutosave.workspace.entryFile]
          ) {
            skipIds.add(WORLD_RUNTIME_OWNER_ID);
          }

          viewport.restoreWorldState(
            {
              sceneBackground: lastAutosave.sceneBackground,
              sceneFog: lastAutosave.sceneFog,
              sceneObjects: lastAutosave.sceneObjects,
            },
            skipIds,
          );

          for (const st of resolvedStates) {
            if (disposed) return;
            const ext = extManager.getExtension(st.id);
            if (!ext) continue;
            if (
              st.version &&
              ext.manifest.version !== st.version &&
              ext.versions.some((v) => v.version === st.version)
            ) {
              await extManager.switchVersion(st.id, st.version);
            }
            if (st.enabled) {
              await extManager.activate(st.id);
            }
          }

          const hydratedDoc = { ...lastAutosave, extensionStates: resolvedStates };
          setCurrentProject(hydratedDoc);
          currentProjectRef.current = hydratedDoc;

          if (
            hydratedDoc.workspace.entryFile &&
            hydratedDoc.workspace.entries[hydratedDoc.workspace.entryFile]
          ) {
            await worldRuntime.run(hydratedDoc.workspace);
          }
        } else {
          const initialConnected: ProjectExtensionState[] = [];
          for (const pkg of storedExts) {
            if (disposed) return;
            if (pkg.enabled) {
              await extManager.activate(pkg.manifest.id);
              initialConnected.push({
                id: pkg.manifest.id,
                version: pkg.manifest.version,
                enabled: true,
              });
            }
          }
          if (initialConnected.length > 0) {
            const nextDoc = {
              ...currentProjectRef.current,
              extensionStates: initialConnected,
            };
            setCurrentProject(nextDoc);
            currentProjectRef.current = nextDoc;
          }
        }

        if (!disposed) {
          setObjectCount(viewport.getUserObjectCount());
          setSaveStatus('saved');
        }
      } finally {
        if (!disposed) {
          hydratingRef.current = false;
        }
      }
    };

    void hydrate();

    return () => {
      disposed = true;
      hydratingRef.current = true;
      if (countRafId !== 0) {
        cancelAnimationFrame(countRafId);
        countRafId = 0;
      }
      if (autosaveTimerRef.current !== null) {
        window.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      unsubWorld();
      unsubExt();
      viewport.controls.removeEventListener('end', onControlsEnd);
      viewport.scene.removeEventListener('childadded', onChildAdded);
      viewport.scene.removeEventListener('childremoved', onChildRemoved);
      worldRuntime.dispose();
      extManager.clearAll();
      viewport.dispose();
      worldRuntimeRef.current = null;
      viewportRef.current = null;
      extManagerRef.current = null;
    };
  }, [scheduleAutosave]);

  const syncStoredExtension = async (id: string) => {
    const em = extManagerRef.current;
    if (!em) return;
    const pkg = em.toStoredPackage(id);
    if (pkg) {
      await extStorageRef.current.save(pkg);
    }
  };

  // World Workspace handlers
  const handleRunWorld = async (wsOverride?: WorldWorkspaceData) => {
    const wr = worldRuntimeRef.current;
    if (!wr) return { ok: false, error: 'Viewport runtime is not ready.' };
    const ws = wsOverride ?? currentProjectRef.current.workspace;
    const res = await wr.run(ws);
    setObjectCount(viewportRef.current?.getUserObjectCount() ?? 0);
    return res;
  };

  const handleStopWorld = async () => {
    const wr = worldRuntimeRef.current;
    if (!wr) return;
    await wr.stop({ entryFile: currentProjectRef.current.workspace.entryFile });
    setObjectCount(viewportRef.current?.getUserObjectCount() ?? 0);
  };

  const handleUpdateWorkspace = (
    nextWorkspace: WorldWorkspaceData,
    options: { runAfter?: boolean } = {},
  ) => {
    const nextDoc: ProjectDocument = {
      ...currentProjectRef.current,
      workspace: nextWorkspace,
    };
    currentProjectRef.current = nextDoc;
    setCurrentProject(nextDoc);
    scheduleAutosave();
    if (options.runAfter) {
      void handleRunWorld(nextWorkspace);
    }
  };

  // Extension library & per-world connection handlers
  const handleActivateExtension = async (id: string) => {
    const em = extManagerRef.current;
    if (!em) return { ok: false, error: 'Viewport runtime is not ready.' };
    const res = await em.activate(id);
    await syncStoredExtension(id);
    const live = em.getExtension(id);
    if (live) {
      upsertConnectedExtensionState(id, live.manifest.version, res.ok);
    }
    setObjectCount(viewportRef.current?.getUserObjectCount() ?? 0);
    scheduleAutosave();
    return res;
  };

  const handleDisableExtension = async (id: string) => {
    const em = extManagerRef.current;
    if (!em) return;
    await em.disable(id);
    await syncStoredExtension(id);
    const live = em.getExtension(id);
    if (live && currentProjectRef.current.extensionStates.some((e) => e.id === id)) {
      upsertConnectedExtensionState(id, live.manifest.version, false);
    }
    setObjectCount(viewportRef.current?.getUserObjectCount() ?? 0);
    scheduleAutosave();
  };

  const handleConnectExtension = async (id: string, enableAfter: boolean) => {
    const em = extManagerRef.current;
    if (!em) return { ok: false, error: 'Viewport runtime is not ready.' };
    const ext = em.getExtension(id);
    if (!ext) return { ok: false, error: `Extension "${id}" not found.` };

    upsertConnectedExtensionState(id, ext.manifest.version, enableAfter);
    if (enableAfter) {
      const res = await em.activate(id);
      await syncStoredExtension(id);
      const updated = em.getExtension(id);
      if (updated) {
        upsertConnectedExtensionState(id, updated.manifest.version, res.ok);
      }
      setObjectCount(viewportRef.current?.getUserObjectCount() ?? 0);
      scheduleAutosave();
      return res;
    }
    scheduleAutosave();
    return { ok: true };
  };

  const handleToggleConnectedExtension = async (id: string, enable: boolean) => {
    if (enable) {
      await handleActivateExtension(id);
    } else {
      await handleDisableExtension(id);
    }
  };

  const handleDisconnectExtension = async (id: string) => {
    const em = extManagerRef.current;
    const extStatus = em?.getExtension(id)?.status;
    if (em && (extStatus === 'running' || extStatus === 'initializing')) {
      await em.disable(id);
      await syncStoredExtension(id);
    }
    // Remove only the world's connection reference; keep the extension in the reusable library
    // and never touch any world workspace files or folders.
    const prev = currentProjectRef.current;
    const nextDoc = {
      ...prev,
      extensionStates: prev.extensionStates.filter((e) => e.id !== id),
    };
    currentProjectRef.current = nextDoc;
    setCurrentProject(nextDoc);
    setObjectCount(viewportRef.current?.getUserObjectCount() ?? 0);
    scheduleAutosave();
  };

  const handleReloadExtension = async (id: string) => {
    const em = extManagerRef.current;
    if (!em) return { ok: false, error: 'Viewport runtime is not ready.' };
    const res = await em.reload(id);
    await syncStoredExtension(id);
    const live = em.getExtension(id);
    if (live) {
      upsertConnectedExtensionState(id, live.manifest.version, res.ok);
    }
    setObjectCount(viewportRef.current?.getUserObjectCount() ?? 0);
    scheduleAutosave();
    return res;
  };

  const handleRemoveExtension = async (id: string) => {
    const em = extManagerRef.current;
    if (!em) return;
    await em.remove(id);
    await extStorageRef.current.remove(id);
    // Remove connection reference if present, without altering any world files/assets
    const prev = currentProjectRef.current;
    if (prev.extensionStates.some((e) => e.id === id)) {
      const nextDoc = {
        ...prev,
        extensionStates: prev.extensionStates.filter((e) => e.id !== id),
      };
      currentProjectRef.current = nextDoc;
      setCurrentProject(nextDoc);
    }
    setObjectCount(viewportRef.current?.getUserObjectCount() ?? 0);
    scheduleAutosave();
  };

  const handleSwitchVersion = async (id: string, version: string) => {
    const em = extManagerRef.current;
    if (!em) return { ok: false, error: 'Viewport runtime is not ready.' };
    const res = await em.switchVersion(id, version);
    await syncStoredExtension(id);
    const live = em.getExtension(id);
    if (live && currentProjectRef.current.extensionStates.some((e) => e.id === id)) {
      upsertConnectedExtensionState(
        id,
        live.manifest.version,
        live.status === 'running' || live.status === 'initializing',
      );
    }
    setObjectCount(viewportRef.current?.getUserObjectCount() ?? 0);
    scheduleAutosave();
    return res;
  };

  const handleExportExtension = (id: string) => {
    const em = extManagerRef.current;
    if (!em) return;
    const pkg = em.toStoredPackage(id);
    if (!pkg) return;

    const blob = new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${pkg.manifest.id}-v${pkg.manifest.version}.novera-ext.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleSaveExtension = async (
    manifest: ExtensionManifest,
    files: Record<string, ExtensionFile>,
    isNew: boolean,
    options: { runAfter: boolean; saveVersion: boolean; folders?: string[] },
  ): Promise<{ ok: boolean; error?: string }> => {
    const em = extManagerRef.current;
    if (!em) return { ok: false, error: 'Viewport runtime is not ready.' };

    const cleanId = manifest.id.trim();
    const normalizedManifest: ExtensionManifest = {
      ...manifest,
      id: cleanId,
      name: manifest.name.trim(),
      version: manifest.version.trim(),
      entry: manifest.entry.trim(),
    };

    if (isNew) {
      if (em.getExtension(cleanId)) {
        return { ok: false, error: `Extension "${cleanId}" already exists.` };
      }
      const now = Date.now();
      const folders = options.folders ? options.folders.slice() : [];
      const pkg: StoredExtension = {
        manifest: normalizedManifest,
        files: structuredClone(files),
        folders,
        versions: [
          {
            version: normalizedManifest.version,
            manifest: structuredClone(normalizedManifest),
            files: structuredClone(files),
            folders: folders.slice(),
            savedAt: now,
          },
        ],
        enabled: false,
        updatedAt: now,
      };
      const installRes = em.installOrReplace(pkg);
      await syncStoredExtension(cleanId);
      if (!installRes.ok) {
        return installRes;
      }
      if (options.runAfter) {
        const actRes = await em.activate(cleanId);
        await syncStoredExtension(cleanId);
        upsertConnectedExtensionState(cleanId, normalizedManifest.version, actRes.ok);
        setObjectCount(viewportRef.current?.getUserObjectCount() ?? 0);
        scheduleAutosave();
        return actRes;
      }
      scheduleAutosave();
      return { ok: true };
    }

    const updateRes = await em.updateManifestAndFiles(
      cleanId,
      normalizedManifest,
      files,
      options,
    );
    await syncStoredExtension(cleanId);
    const live = em.getExtension(cleanId);
    if (
      live &&
      (options.runAfter || currentProjectRef.current.extensionStates.some((e) => e.id === cleanId))
    ) {
      upsertConnectedExtensionState(
        cleanId,
        live.manifest.version,
        live.status === 'running' || live.status === 'initializing',
      );
    }
    setObjectCount(viewportRef.current?.getUserObjectCount() ?? 0);
    scheduleAutosave();
    return updateRes;
  };

  const handleImportExtensionFiles = async (
    fileList: FileList,
  ): Promise<{ ok: boolean; error?: string }> => {
    const em = extManagerRef.current;
    if (!em) return { ok: false, error: 'Viewport runtime is not ready.' };

    try {
      const pkg = await importExtensionFromFileList(fileList);
      const res = em.installOrReplace(pkg);
      await syncStoredExtension(pkg.manifest.id);
      scheduleAutosave();
      return res;
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  };

  const handleUpdateSettings = (patch: Partial<AppSettings>) => {
    const next = { ...settingsRef.current, ...patch };
    setSettings(next);
    settingsRef.current = next;
    viewportRef.current?.applySettings(next);
    scheduleAutosave();
  };

  const handleClearWorld = () => {
    void worldRuntimeRef.current?.stop({ entryFile: currentProjectRef.current.workspace.entryFile });
    viewportRef.current?.clearWorld();
    setObjectCount(viewportRef.current?.getUserObjectCount() ?? 0);
    scheduleAutosave();
  };

  const handleCreateNewProject = async () => {
    const em = extManagerRef.current;
    const vp = viewportRef.current;
    const wr = worldRuntimeRef.current;
    hydratingRef.current = true;
    try {
      if (wr) {
        await wr.stop({ entryFile: null });
      }
      if (em) {
        for (const ext of em.getExtensions()) {
          if (ext.status === 'running' || ext.status === 'initializing') {
            await em.disable(ext.manifest.id);
          }
          await syncStoredExtension(ext.manifest.id);
        }
      }
      if (vp) {
        vp.clearWorld();
        vp.resetCamera();
        vp.applySettings({ showReferenceGrid: false });
      }
      const nextSettings: AppSettings = { showReferenceGrid: false };
      setSettings(nextSettings);
      settingsRef.current = nextSettings;

      const fresh = createEmptyProjectDocument('Untitled World');
      setCurrentProject(fresh);
      currentProjectRef.current = fresh;
      setObjectCount(0);
      await projectStorageRef.current.saveProject(fresh);
      setSaveStatus('saved');
    } finally {
      hydratingRef.current = false;
    }
  };

  const handleLoadProjectDocument = async (rawDoc: ProjectDocument) => {
    const vp = viewportRef.current;
    const em = extManagerRef.current;
    const wr = worldRuntimeRef.current;
    if (!vp || !em) return;

    const doc = migrateAndNormalizeProject(rawDoc);
    await projectStorageRef.current.saveBackup(captureProjectDocument(true), 'pre-load');

    hydratingRef.current = true;
    try {
      if (wr) {
        await wr.stop({ entryFile: null });
      }
      for (const ext of em.getExtensions()) {
        if (ext.status === 'running' || ext.status === 'initializing') {
          await em.disable(ext.manifest.id);
        }
      }
      vp.clearWorld();

      if (doc.embeddedExtensions) {
        for (const pkg of doc.embeddedExtensions) {
          const existing = em.getExtension(pkg.manifest.id);
          if (!existing) {
            em.installOrReplace(pkg);
            await syncStoredExtension(pkg.manifest.id);
          } else {
            // Merge missing version snapshots without clobbering user's newer local files
            const refState = doc.extensionStates.find((s) => s.id === pkg.manifest.id);
            if (
              refState &&
              !existing.versions.some((v) => v.version === refState.version)
            ) {
              em.installOrReplace(pkg);
              await syncStoredExtension(pkg.manifest.id);
            }
          }
        }
      }

      const nextSettings = { ...doc.settings };
      setSettings(nextSettings);
      settingsRef.current = nextSettings;
      vp.applySettings(nextSettings);
      vp.setCameraPose(doc.camera.position, doc.camera.target, doc.camera.fov);

      const skipIds = new Set<string>();
      for (const st of doc.extensionStates) {
        if (st.enabled && em.getExtension(st.id)) {
          skipIds.add(st.id);
        }
      }
      if (doc.workspace.entryFile && doc.workspace.entries[doc.workspace.entryFile]) {
        skipIds.add(WORLD_RUNTIME_OWNER_ID);
      }

      vp.restoreWorldState(
        {
          sceneBackground: doc.sceneBackground,
          sceneFog: doc.sceneFog,
          sceneObjects: doc.sceneObjects,
        },
        skipIds,
      );

      for (const st of doc.extensionStates) {
        const existing = em.getExtension(st.id);
        if (!existing) continue;
        if (
          st.version &&
          existing.manifest.version !== st.version &&
          existing.versions.some((v) => v.version === st.version)
        ) {
          await em.switchVersion(st.id, st.version);
        }
        if (st.enabled) {
          await em.activate(st.id);
        }
        await syncStoredExtension(st.id);
      }

      setCurrentProject(doc);
      currentProjectRef.current = doc;

      if (wr && doc.workspace.entryFile && doc.workspace.entries[doc.workspace.entryFile]) {
        await wr.run(doc.workspace);
      }

      setObjectCount(vp.getUserObjectCount());
      await projectStorageRef.current.saveProject(doc);
      setSaveStatus('saved');
    } finally {
      hydratingRef.current = false;
    }
  };

  const handleExportProjectJson = () => {
    const doc = captureProjectDocument(true);
    const json = projectStorageRef.current.serializeToJsonString(doc);
    const slug = doc.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'novera-world';
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slug}.novera.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const activeExtensionCount = extensions.filter((e) => e.status === 'running').length;

  return (
    <div
      data-testid="novera-app"
      data-object-count={objectCount}
      data-extension-count={extensions.length}
      data-active-extension-count={activeExtensionCount}
      data-world-status={worldRuntimeState.status}
      className="h-dvh w-screen overflow-hidden flex flex-col bg-[#090b10] text-neutral-100"
    >
      <TopBar
        projectName={currentProject.name}
        saveStatus={saveStatus}
        onOpenProjects={() => setProjectsOpen(true)}
        onResetCamera={() => viewportRef.current?.resetCamera()}
        onOpenSettings={() => setSettingsOpen(true)}
        studioOpen={studioOpen}
        studioMode={studioMode}
        onToggleWorld={() => {
          if (studioOpen && studioMode === 'world') {
            setStudioOpen(false);
          } else {
            setStudioMode('world');
            setStudioOpen(true);
          }
        }}
        worldRunning={worldRuntimeState.status === 'running'}
        onToggleExtensions={() => {
          if (studioOpen && studioMode === 'extensions') {
            setStudioOpen(false);
          } else {
            setStudioMode('extensions');
            setStudioOpen(true);
          }
        }}
        activeExtensionCount={activeExtensionCount}
      />

      <div className="flex-1 flex flex-col md:flex-row min-h-0 relative overflow-hidden">
        <main className="flex-1 relative min-w-0 min-h-0 bg-[#090b10]">
          <div ref={viewportMountRef} className="w-full h-full" />

          {objectCount === 0 && !studioOpen && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-4">
              <div className="pointer-events-auto max-w-xs text-center space-y-2.5 bg-[#0f131c]/92 border border-white/[0.08] rounded-sm px-4 py-3.5">
                <p className="text-xs font-medium text-neutral-200">Empty 3D World</p>
                <p className="text-xs text-neutral-400 leading-relaxed">
                  Build with your own World Workspace files and scripts, or create reusable Three.js extensions.
                </p>
                <div className="flex items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setStudioMode('world');
                      setStudioOpen(true);
                    }}
                    className="min-h-[40px] sm:min-h-[34px] px-3.5 rounded-sm bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white"
                  >
                    Open World
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setStudioMode('extensions');
                      setStudioOpen(true);
                    }}
                    className="min-h-[40px] sm:min-h-[34px] px-3.5 rounded-sm bg-[#1a202e] hover:bg-[#232b3d] border border-white/12 text-xs font-medium text-neutral-100"
                  >
                    Extensions
                  </button>
                </div>
              </div>
            </div>
          )}
        </main>

        <CodeEditStudio
          open={studioOpen}
          mode={studioMode}
          onChangeMode={setStudioMode}
          onClose={() => setStudioOpen(false)}
          workspace={currentProject.workspace}
          worldRuntime={worldRuntimeState}
          onUpdateWorkspace={handleUpdateWorkspace}
          onRunWorld={handleRunWorld}
          onStopWorld={handleStopWorld}
          connectedExtensions={currentProject.extensionStates}
          installedExtensions={extensions}
          onConnectExtension={handleConnectExtension}
          onToggleConnectedExtension={handleToggleConnectedExtension}
          onDisconnectExtension={handleDisconnectExtension}
          onSwitchConnectedVersion={handleSwitchVersion}
          onActivateExtension={handleActivateExtension}
          onDisableExtension={handleDisableExtension}
          onReloadExtension={handleReloadExtension}
          onRemoveExtension={handleRemoveExtension}
          onExportExtension={handleExportExtension}
          onSaveExtension={handleSaveExtension}
          onImportExtensionFiles={handleImportExtensionFiles}
        />
      </div>

      <ProjectModal
        open={projectsOpen}
        onClose={() => setProjectsOpen(false)}
        storage={projectStorageRef.current}
        currentProject={currentProject}
        onRenameProject={(name) => {
          setCurrentProject((prev) => {
            const next = { ...prev, name };
            currentProjectRef.current = next;
            return next;
          });
          scheduleAutosave();
        }}
        onSaveNow={() => persistCurrentProject('manual')}
        onCreateNewProject={() => void handleCreateNewProject()}
        onLoadProjectDocument={(doc) => void handleLoadProjectDocument(doc)}
        onExportJson={handleExportProjectJson}
      />

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        onUpdateSettings={handleUpdateSettings}
        onClearWorld={handleClearWorld}
      />
    </div>
  );
}
