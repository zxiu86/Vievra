import { useCallback, useEffect, useRef, useState } from 'react';
import { NoveraViewport } from './core/runtime/NoveraViewport';
import type { AppSettings, ProjectDocument } from './core/types';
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
import { ExtensionsPanel } from './ui/ExtensionsPanel';
import { ProjectModal } from './ui/ProjectModal';
import { SettingsModal } from './ui/SettingsModal';
import { TopBar } from './ui/TopBar';

export default function App() {
  const viewportMountRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<NoveraViewport | null>(null);
  const extManagerRef = useRef<ExtensionManager | null>(null);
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
  const [objectCount, setObjectCount] = useState(0);
  const [saveStatus, setSaveStatus] = useState<'saved' | 'dirty' | 'saving'>('saved');

  const [extensionsOpen, setExtensionsOpen] = useState(false);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const autosaveTimerRef = useRef<number | null>(null);
  const hydratingRef = useRef(true);

  const captureProjectDocument = useCallback((includeExtensions = false): ProjectDocument => {
    const vp = viewportRef.current;
    const em = extManagerRef.current;
    const base = currentProjectRef.current;

    const activeIds = em ? em.getActiveExtensionIds() : new Set<string>();
    const worldState = vp
      ? vp.exportWorldState({
          skipActiveExtensionObjects: !includeExtensions,
          activeExtensionIds: activeIds,
        })
      : { sceneBackground: null, sceneFog: null, sceneObjects: [] };
    const camera = vp ? vp.getCameraPose() : base.camera;
    const exts = em ? em.getExtensions() : [];
    const extensionStates = exts.map((e) => ({
      id: e.manifest.id,
      version: e.manifest.version,
      enabled: e.status === 'active',
    }));

    let embeddedExtensions: StoredExtension[] | undefined;
    if (includeExtensions && em) {
      embeddedExtensions = exts
        .map((e) => em.toStoredPackage(e.manifest.id))
        .filter((pkg): pkg is StoredExtension => pkg !== null);
    }

    return migrateAndNormalizeProject({
      ...base,
      updatedAt: new Date().toISOString(),
      camera,
      sceneBackground: worldState.sceneBackground,
      sceneFog: worldState.sceneFog,
      sceneObjects: worldState.sceneObjects,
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

  useEffect(() => {
    const container = viewportMountRef.current;
    if (!container) return;

    let disposed = false;
    hydratingRef.current = true;

    const viewport = new NoveraViewport(container, { showReferenceGrid: false });
    const extManager = new ExtensionManager(viewport);

    viewportRef.current = viewport;
    extManagerRef.current = extManager;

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

    const hydrate = async () => {
      try {
        const storedExts = await extStorageRef.current.listAll();
        if (disposed) return;

        for (const pkg of storedExts) {
          extManager.installOrReplace(pkg);
        }

        const lastAutosave = projectStorageRef.current.loadLastAutosave();
        if (disposed) return;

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

          const enabledSet = new Set<string>();
          if (lastAutosave.extensionStates.length > 0) {
            for (const st of lastAutosave.extensionStates) {
              if (st.enabled && extManager.getExtension(st.id)) {
                enabledSet.add(st.id);
              }
            }
          } else {
            for (const pkg of storedExts) {
              if (pkg.enabled) enabledSet.add(pkg.manifest.id);
            }
          }

          viewport.restoreWorldState(
            {
              sceneBackground: lastAutosave.sceneBackground,
              sceneFog: lastAutosave.sceneFog,
              sceneObjects: lastAutosave.sceneObjects,
            },
            enabledSet,
          );

          for (const id of enabledSet) {
            if (disposed) return;
            await extManager.activate(id);
          }

          setCurrentProject(lastAutosave);
          currentProjectRef.current = lastAutosave;
        } else {
          for (const pkg of storedExts) {
            if (disposed) return;
            if (pkg.enabled) {
              await extManager.activate(pkg.manifest.id);
            }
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
      unsubExt();
      viewport.controls.removeEventListener('end', onControlsEnd);
      viewport.scene.removeEventListener('childadded', onChildAdded);
      viewport.scene.removeEventListener('childremoved', onChildRemoved);
      extManager.clearAll();
      viewport.dispose();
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

  const handleActivateExtension = async (id: string) => {
    const em = extManagerRef.current;
    if (!em) return { ok: false, error: 'Viewport runtime is not ready.' };
    const res = await em.activate(id);
    await syncStoredExtension(id);
    setObjectCount(viewportRef.current?.getUserObjectCount() ?? 0);
    scheduleAutosave();
    return res;
  };

  const handleDisableExtension = async (id: string) => {
    const em = extManagerRef.current;
    if (!em) return;
    await em.disable(id);
    await syncStoredExtension(id);
    setObjectCount(viewportRef.current?.getUserObjectCount() ?? 0);
    scheduleAutosave();
  };

  const handleReloadExtension = async (id: string) => {
    const em = extManagerRef.current;
    if (!em) return { ok: false, error: 'Viewport runtime is not ready.' };
    const res = await em.reload(id);
    await syncStoredExtension(id);
    setObjectCount(viewportRef.current?.getUserObjectCount() ?? 0);
    scheduleAutosave();
    return res;
  };

  const handleRemoveExtension = async (id: string) => {
    const em = extManagerRef.current;
    if (!em) return;
    await em.remove(id);
    await extStorageRef.current.remove(id);
    setObjectCount(viewportRef.current?.getUserObjectCount() ?? 0);
    scheduleAutosave();
  };

  const handleSwitchVersion = async (id: string, version: string) => {
    const em = extManagerRef.current;
    if (!em) return { ok: false, error: 'Viewport runtime is not ready.' };
    const res = await em.switchVersion(id, version);
    await syncStoredExtension(id);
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
    options: { runAfter: boolean; saveVersion: boolean },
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
      const pkg: StoredExtension = {
        manifest: normalizedManifest,
        files: structuredClone(files),
        versions: [
          {
            version: normalizedManifest.version,
            manifest: structuredClone(normalizedManifest),
            files: structuredClone(files),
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
    viewportRef.current?.clearWorld();
    setObjectCount(viewportRef.current?.getUserObjectCount() ?? 0);
    scheduleAutosave();
  };

  const handleCreateNewProject = async () => {
    const em = extManagerRef.current;
    const vp = viewportRef.current;
    hydratingRef.current = true;
    try {
      if (em) {
        for (const ext of em.getExtensions()) {
          if (ext.status === 'active') {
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
    if (!vp || !em) return;

    const doc = migrateAndNormalizeProject(rawDoc);
    await projectStorageRef.current.saveBackup(captureProjectDocument(true), 'pre-load');

    hydratingRef.current = true;
    try {
      for (const ext of em.getExtensions()) {
        if (ext.status === 'active') {
          await em.disable(ext.manifest.id);
        }
      }

      if (doc.embeddedExtensions) {
        for (const pkg of doc.embeddedExtensions) {
          em.installOrReplace(pkg);
          await syncStoredExtension(pkg.manifest.id);
        }
      }

      const nextSettings = { ...doc.settings };
      setSettings(nextSettings);
      settingsRef.current = nextSettings;
      vp.applySettings(nextSettings);
      vp.setCameraPose(doc.camera.position, doc.camera.target, doc.camera.fov);

      const activeIds = new Set<string>();
      for (const st of doc.extensionStates) {
        if (st.enabled && em.getExtension(st.id)) {
          activeIds.add(st.id);
        }
      }

      vp.restoreWorldState(
        {
          sceneBackground: doc.sceneBackground,
          sceneFog: doc.sceneFog,
          sceneObjects: doc.sceneObjects,
        },
        activeIds,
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

  const activeExtensionCount = extensions.filter((e) => e.status === 'active').length;

  return (
    <div
      data-testid="novera-app"
      data-object-count={objectCount}
      data-extension-count={extensions.length}
      data-active-extension-count={activeExtensionCount}
      className="h-dvh w-screen overflow-hidden flex flex-col bg-[#090b10] text-neutral-100"
    >
      <TopBar
        projectName={currentProject.name}
        saveStatus={saveStatus}
        onOpenProjects={() => setProjectsOpen(true)}
        onResetCamera={() => viewportRef.current?.resetCamera()}
        onOpenSettings={() => setSettingsOpen(true)}
        extensionsOpen={extensionsOpen}
        onToggleExtensions={() => setExtensionsOpen((v) => !v)}
        activeExtensionCount={activeExtensionCount}
      />

      <div className="flex-1 flex flex-col md:flex-row min-h-0 relative overflow-hidden">
        <main className="flex-1 relative min-w-0 min-h-0 bg-[#090b10]">
          <div ref={viewportMountRef} className="w-full h-full" />

          {objectCount === 0 && !extensionsOpen && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-4">
              <div className="pointer-events-auto max-w-xs text-center space-y-2.5 bg-[#0f131c]/85 border border-white/[0.08] rounded-lg px-4 py-3.5">
                <p className="text-xs font-medium text-neutral-200">Empty 3D World</p>
                <p className="text-xs text-neutral-400 leading-relaxed">
                  Everything in NOVERA is created through JavaScript and native Three.js extensions.
                </p>
                <button
                  type="button"
                  onClick={() => setExtensionsOpen(true)}
                  className="min-h-[40px] sm:min-h-[32px] px-3.5 rounded-md bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white"
                >
                  Open Extensions
                </button>
              </div>
            </div>
          )}
        </main>

        <ExtensionsPanel
          open={extensionsOpen}
          onClose={() => setExtensionsOpen(false)}
          extensions={extensions}
          onActivate={handleActivateExtension}
          onDisable={handleDisableExtension}
          onReload={handleReloadExtension}
          onRemove={handleRemoveExtension}
          onSwitchVersion={handleSwitchVersion}
          onExportExtension={handleExportExtension}
          onSaveExtension={handleSaveExtension}
          onImportFiles={handleImportExtensionFiles}
        />
      </div>

      <ProjectModal
        open={projectsOpen}
        onClose={() => setProjectsOpen(false)}
        storage={projectStorageRef.current}
        currentProject={currentProject}
        onRenameProject={(name) => {
          setCurrentProject((prev) => ({ ...prev, name }));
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
