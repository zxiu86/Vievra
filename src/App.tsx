import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  StudioEngine,
  type GizmoMode,
  type StudioEngineSettings,
} from './core/engine/StudioEngine';
import { solvePlacement, type PlacementSolution } from './core/placement/PlacementSystem';
import { ResourceManager } from './core/resources/ResourceManager';
import { removeKeyframe, upsertKeyframe } from './core/timeline/TimelineEngine';
import {
  type DirectorCamera,
  type EnvironmentConfig,
  type ProjectDocument,
  type Transform,
  type Vec3,
  type WorldEntity,
} from './core/types';
import { WorldRuntime } from './core/world/WorldRuntime';
import type {
  AssetDefinition,
  CustomExtensionPackage,
  ExtensionToolDefinition,
} from './extensions/ExtensionAPI';
import { ExtensionRegistry, type ExtensionRecord } from './extensions/ExtensionRegistry';
import { BUILTIN_EXTENSIONS } from './extensions/builtin';
import { HistoryManager } from './persistence/HistoryManager';
import { createEmptyProjectDocument } from './persistence/ProjectSchema';
import { ProjectStorage } from './persistence/ProjectStorage';
import { BottomTimeline } from './ui/BottomTimeline';
import { ExportModal } from './ui/ExportModal';
import { LeftStudioPanel, type LeftTab } from './ui/LeftStudioPanel';
import { ProjectModal } from './ui/ProjectModal';
import { RightInspector } from './ui/RightInspector';
import { TopBar } from './ui/TopBar';

function makeEntityFromAsset(
  asset: AssetDefinition,
  position: Vec3,
  rotationY = 0,
  extraProps?: Record<string, unknown>,
): WorldEntity {
  const now = Date.now();
  const id = `ent_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const entity: WorldEntity = {
    id,
    name: asset.name,
    assetId: asset.id,
    extensionId: asset.extensionId,
    extensionVersion: '1.0.0',
    category: asset.category,
    transform: {
      position: { ...position },
      rotation: { x: 0, y: rotationY, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    },
    pivot: asset.pivot,
    footprint: { ...asset.footprint },
    surfaceCapabilities: asset.surfaceCapabilities ? [...asset.surfaceCapabilities] : undefined,
    properties: { ...asset.defaultProperties, ...(extraProps ?? {}) },
    localLights: asset.defaultLocalLights ? structuredClone(asset.defaultLocalLights) : undefined,
    visible: true,
    locked: false,
    createdAt: now,
    updatedAt: now,
  };
  if (asset.createSnapshot) {
    entity.snapshot = asset.createSnapshot(entity);
  }
  return entity;
}

export default function App() {
  const viewportMountRef = useRef<HTMLDivElement | null>(null);

  // Core Singletons
  const worldRef = useRef<WorldRuntime | null>(null);
  const resourcesRef = useRef<ResourceManager | null>(null);
  const extensionsRef = useRef<ExtensionRegistry | null>(null);
  const engineRef = useRef<StudioEngine | null>(null);
  const historyRef = useRef<HistoryManager | null>(null);
  const storageRef = useRef<ProjectStorage>(new ProjectStorage());

  // React UI State
  const [projectMeta, setProjectMeta] = useState<{ id: string; name: string; createdAt: string }>(() => {
    const empty = createEmptyProjectDocument('NOVERA World 01');
    return { id: empty.id, name: empty.name, createdAt: empty.createdAt };
  });
  const [saveStatus, setSaveStatus] = useState<'saved' | 'dirty' | 'saving'>('saved');

  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [leftTab, setLeftTab] = useState<LeftTab>('assets');

  const [gizmoMode, setGizmoMode] = useState<GizmoMode>('translate');
  const [projectionMode, setProjectionMode] = useState<'perspective' | 'orthographic'>('perspective');
  const [aspectOverlay, setAspectOverlay] = useState<'none' | '9:16' | '16:9' | '1:1'>('none');
  const [engineSettings, setEngineSettings] = useState<StudioEngineSettings>({
    gridVisible: true,
    gridSize: 120,
    snapEnabled: true,
    snapStep: 1,
    rotationSnapDeg: 15,
    voidPlaneHelperEnabled: false,
    helpersVisible: true,
  });

  const [assets, setAssets] = useState<AssetDefinition[]>([]);
  const [tools, setTools] = useState<ExtensionToolDefinition[]>([]);
  const [extensions, setExtensions] = useState<ExtensionRecord[]>([]);
  const [entities, setEntities] = useState<WorldEntity[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [favorites, setFavorites] = useState<Set<string>>(() => new Set());
  const [activePlacementAsset, setActivePlacementAsset] = useState<AssetDefinition | null>(null);
  const [hoverPlacement, setHoverPlacement] = useState<PlacementSolution | null>(null);

  const [directorCameras, setDirectorCameras] = useState<DirectorCamera[]>([]);
  const [activeDirectorCamId, setActiveDirectorCamId] = useState<string | null>(null);
  const [environment, setEnvironment] = useState<EnvironmentConfig>(() =>
    createEmptyProjectDocument().environment,
  );
  const [timeline, setTimeline] = useState(() => createEmptyProjectDocument().timeline);
  const [playheadTime, setPlayheadTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);

  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);

  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [projectModalOpen, setProjectModalOpen] = useState(false);
  const [extraProjectData, setExtraProjectData] = useState<Record<string, unknown> | undefined>(undefined);

  const [viewportStats, setViewportStats] = useState({
    fps: 60,
    drawCalls: 0,
    triangles: 0,
    isSoftwareGl: false,
  });

  const markDirty = useCallback(() => {
    setSaveStatus('dirty');
  }, []);

  const buildProjectDocument = useCallback((): ProjectDocument => {
    const world = worldRef.current;
    const engine = engineRef.current;
    const ext = extensionsRef.current;
    const pose = engine?.getCurrentCameraPose();

    return {
      schemaVersion: 1,
      id: projectMeta.id,
      name: projectMeta.name,
      createdAt: projectMeta.createdAt,
      updatedAt: new Date().toISOString(),
      environment: world ? world.getEnvironment() : environment,
      viewportCamera: {
        position: pose?.position ?? { x: 24, y: 18, z: 28 },
        target: pose?.target ?? { x: 0, y: 0, z: 0 },
        fov: pose?.fov ?? 48,
        projection: projectionMode,
      },
      directorCameras: world ? world.getDirectorCameras() : directorCameras,
      activeDirectorCameraId: world ? world.getActiveDirectorCameraId() : activeDirectorCamId,
      entities: world ? world.getAllEntities() : entities,
      timeline: world ? world.getTimeline() : timeline,
      extensionRefs: ext
        ? ext.getExtensions().map((r) => ({
            id: r.manifest.id,
            version: r.manifest.version,
            enabled: r.status === 'active',
          }))
        : [],
      settings: engine ? engine.getSettings() : engineSettings,
      extra: extraProjectData,
    };
  }, [
    projectMeta,
    environment,
    projectionMode,
    directorCameras,
    activeDirectorCamId,
    entities,
    timeline,
    engineSettings,
    extraProjectData,
  ]);

  const saveNow = useCallback(
    async (withBackup = false) => {
      setSaveStatus('saving');
      const doc = buildProjectDocument();
      await storageRef.current.saveProject(doc);
      if (withBackup) {
        await storageRef.current.saveBackup(doc, 'manual');
      }
      setSaveStatus('saved');
    },
    [buildProjectDocument],
  );

  // Sync placement asset to Three.js engine
  useEffect(() => {
    engineRef.current?.setPlacementAsset(activePlacementAsset);
  }, [activePlacementAsset]);

  // Spawn entity helper with Undo/Redo
  const spawnEntity = useCallback(
    (asset: AssetDefinition, position: Vec3, rotationY = 0, props?: Record<string, unknown>) => {
      const world = worldRef.current;
      const history = historyRef.current;
      if (!world || !history) return null;

      const entity = makeEntityFromAsset(asset, position, rotationY, props);
      history.execute({
        label: `Place ${asset.name}`,
        execute: () => {
          world.addEntity(entity);
        },
        undo: () => {
          world.removeEntity(entity.id);
        },
      });
      setSelectedIds([entity.id]);
      engineRef.current?.setSelectedEntityIds([entity.id]);
      markDirty();
      return entity;
    },
    [markDirty],
  );

  const loadProjectDocument = useCallback(async (doc: ProjectDocument) => {
    const world = worldRef.current;
    const engine = engineRef.current;
    const extRegistry = extensionsRef.current;
    if (!world || !engine || !extRegistry) return;

    // Backup current non-empty world before replacing
    if (world.getEntityCount() > 0) {
      await storageRef.current.saveBackup(buildProjectDocument(), 'pre-load');
    }

    world.clearWorld();
    historyRef.current?.clear();

    // Respect saved extension enable/disable states when present
    if (doc.extensionRefs && doc.extensionRefs.length > 0) {
      for (const ref of doc.extensionRefs) {
        const status = extRegistry.getExtensionStatus(ref.id);
        if (status !== null) {
          if (ref.enabled && status !== 'active') await extRegistry.activate(ref.id);
          if (!ref.enabled && status === 'active') await extRegistry.disable(ref.id);
        }
      }
    }

    setProjectMeta({ id: doc.id, name: doc.name, createdAt: doc.createdAt });
    setExtraProjectData(doc.extra);

    world.setEnvironment(doc.environment);
    world.setDirectorCameras(doc.directorCameras, doc.activeDirectorCameraId);
    world.setTimeline(doc.timeline);
    for (const ent of doc.entities) {
      world.addEntity(ent);
    }

    setEngineSettings(doc.settings);
    engine.updateSettings(doc.settings);
    setProjectionMode(doc.viewportCamera.projection);
    engine.setProjectionMode(doc.viewportCamera.projection);
    engine.setCameraView(doc.viewportCamera.position, doc.viewportCamera.target, true);

    setSelectedIds([]);
    engine.setSelectedEntityIds([]);
    setPlayheadTime(0);
    setIsPlaying(false);
    setSaveStatus('saved');
  }, [buildProjectDocument]);

  // Initialize Core Systems & WebGL Engine once
  useEffect(() => {
    const mountEl = viewportMountRef.current;
    if (!mountEl) return;

    const world = new WorldRuntime(64);
    const resources = new ResourceManager();
    const history = new HistoryManager(100, () => {
      setCanUndo(history.canUndo());
      setCanRedo(history.canRedo());
    });

    const extRegistry = new ExtensionRegistry(world, resources, (asset, pos, props) => {
      const entity = makeEntityFromAsset(asset, pos, 0, props);
      world.addEntity(entity);
      markDirty();
      return entity;
    });

    worldRef.current = world;
    resourcesRef.current = resources;
    extensionsRef.current = extRegistry;
    historyRef.current = history;

    const syncWorldLists = () => {
      setEntities(world.getAllEntities());
      setEnvironment(world.getEnvironment());
      setDirectorCameras(world.getDirectorCameras());
      setActiveDirectorCamId(world.getActiveDirectorCameraId());
      setTimeline(world.getTimeline());
    };

    const unsubWorld = [
      world.events.on('entity:added', syncWorldLists),
      world.events.on('entity:updated', syncWorldLists),
      world.events.on('entity:removed', syncWorldLists),
      world.events.on('world:cleared', syncWorldLists),
      world.events.on('environment:changed', syncWorldLists),
      world.events.on('cameras:changed', syncWorldLists),
      world.events.on('timeline:changed', syncWorldLists),
      extRegistry.events.on('extensions:changed', (list) => setExtensions(list)),
      extRegistry.events.on('assets:changed', (list) => setAssets(list)),
      extRegistry.events.on('tools:changed', (list) => setTools(list)),
    ];

    const engine = new StudioEngine(mountEl, world, resources, extRegistry, {
      onSelectEntities: (ids) => setSelectedIds(ids),
      onEntityTransformCommit: (id, before, after) => {
        history.record({
          label: 'Transform Object',
          execute: () => world.updateEntityTransform(id, after),
          undo: () => world.updateEntityTransform(id, before),
        });
        markDirty();
      },
      onPlaceEntityRequest: (assetId, pos, rotY) => {
        const asset = extRegistry.getAsset(assetId);
        if (!asset) return;
        const entity = makeEntityFromAsset(asset, pos, rotY);
        history.execute({
          label: `Place ${asset.name}`,
          execute: () => world.addEntity(entity),
          undo: () => world.removeEntity(entity.id),
        });
        setSelectedIds([entity.id]);
        engine.setSelectedEntityIds([entity.id]);
        markDirty();
      },
      onHoverPlacementChange: (sol) => setHoverPlacement(sol),
      onPlayheadTick: (t) => setPlayheadTime(t),
      onStatsTick: (stats) => setViewportStats(stats),
    });
    engineRef.current = engine;

    // Discover & activate built-in extensions (world itself remains 100% empty!)
    (async () => {
      for (const ext of BUILTIN_EXTENSIONS) {
        extRegistry.install(ext, { builtIn: true });
        await extRegistry.activate(ext.manifest.id);
      }

      // Restore last autosave ONLY if user previously saved a project in this browser
      const autosaved = storageRef.current.loadLastAutosave();
      if (autosaved && autosaved.entities.length > 0) {
        setProjectMeta({
          id: autosaved.id,
          name: autosaved.name,
          createdAt: autosaved.createdAt,
        });
        setExtraProjectData(autosaved.extra);
        world.setEnvironment(autosaved.environment);
        world.setDirectorCameras(autosaved.directorCameras, autosaved.activeDirectorCameraId);
        world.setTimeline(autosaved.timeline);
        for (const ent of autosaved.entities) {
          world.addEntity(ent);
        }
        setEngineSettings(autosaved.settings);
        engine.updateSettings(autosaved.settings);
        engine.setCameraView(
          autosaved.viewportCamera.position,
          autosaved.viewportCamera.target,
          true,
        );
      }
    })();

    return () => {
      unsubWorld.forEach((u) => u());
      engine.dispose();
      resources.disposeAll();
      engineRef.current = null;
      worldRef.current = null;
    };
  }, [markDirty]);

  // Debounced autosave when project becomes dirty
  useEffect(() => {
    if (saveStatus !== 'dirty') return;
    const timer = window.setTimeout(() => {
      saveNow(false);
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [saveStatus, saveNow]);

  // Studio keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
      ) {
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        historyRef.current?.undo();
        markDirty();
      } else if (
        (e.ctrlKey || e.metaKey) &&
        (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))
      ) {
        e.preventDefault();
        historyRef.current?.redo();
        markDirty();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        saveNow(true);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        handleDuplicateSelected();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedIds.length > 0) {
          e.preventDefault();
          handleDeleteSelected();
        }
      } else if (e.key.toLowerCase() === 'f') {
        engineRef.current?.focusSelected();
      } else if (!activePlacementAsset) {
        if (e.key.toLowerCase() === 'g') {
          setGizmoMode('translate');
          engineRef.current?.setGizmoMode('translate');
        } else if (e.key.toLowerCase() === 'r') {
          setGizmoMode('rotate');
          engineRef.current?.setGizmoMode('rotate');
        } else if (e.key.toLowerCase() === 's') {
          setGizmoMode('scale');
          engineRef.current?.setGizmoMode('scale');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const selectedEntities = useMemo(
    () => entities.filter((e) => selectedIds.includes(e.id)),
    [entities, selectedIds],
  );

  const activeDirectorCamera = useMemo(
    () => directorCameras.find((c) => c.id === activeDirectorCamId) ?? null,
    [directorCameras, activeDirectorCamId],
  );

  const handleDeleteSelected = () => {
    const world = worldRef.current;
    const history = historyRef.current;
    if (!world || !history || selectedIds.length === 0) return;

    const snapshots = selectedIds
      .map((id) => world.getEntity(id))
      .filter((e): e is WorldEntity => Boolean(e))
      .map((e) => structuredClone(e));

    history.execute({
      label: `Delete ${snapshots.length} object(s)`,
      execute: () => {
        snapshots.forEach((s) => world.removeEntity(s.id));
      },
      undo: () => {
        snapshots.forEach((s) => world.addEntity(s));
      },
    });
    setSelectedIds([]);
    engineRef.current?.setSelectedEntityIds([]);
    markDirty();
  };

  const handleDuplicateSelected = () => {
    const world = worldRef.current;
    const history = historyRef.current;
    if (!world || !history || selectedIds.length === 0) return;

    const clones: WorldEntity[] = [];
    for (const id of selectedIds) {
      const orig = world.getEntity(id);
      if (!orig) continue;
      const now = Date.now();
      const copy = structuredClone(orig);
      copy.id = `ent_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      copy.name = `${orig.name} Copy`;
      copy.transform.position.x += Math.max(2, orig.footprint.x * 0.6);
      copy.createdAt = now;
      copy.updatedAt = now;
      clones.push(copy);
    }

    if (clones.length === 0) return;
    history.execute({
      label: `Duplicate ${clones.length} object(s)`,
      execute: () => clones.forEach((c) => world.addEntity(c)),
      undo: () => clones.forEach((c) => world.removeEntity(c.id)),
    });
    const newIds = clones.map((c) => c.id);
    setSelectedIds(newIds);
    engineRef.current?.setSelectedEntityIds(newIds);
    markDirty();
  };

  const handleDropToSurface = (id: string) => {
    const world = worldRef.current;
    const history = historyRef.current;
    if (!world || !history) return;
    const ent = world.getEntity(id);
    if (!ent) return;
    const sol = solvePlacement(world, {
      worldX: ent.transform.position.x,
      worldZ: ent.transform.position.z,
      footprint: ent.footprint,
      scale: ent.transform.scale,
      pivot: ent.pivot,
      snapEnabled: false,
      snapStep: 1,
      allowVoidPlane: engineSettings.voidPlaneHelperEnabled,
    });
    if (!sol.valid) return;
    const before = structuredClone(ent.transform);
    const after: Transform = {
      ...before,
      position: { ...sol.position },
    };
    history.execute({
      label: 'Snap to Surface',
      execute: () => world.updateEntityTransform(id, after),
      undo: () => world.updateEntityTransform(id, before),
    });
    markDirty();
  };

  const handleKeyframeEntity = (entity: WorldEntity) => {
    const world = worldRef.current;
    if (!world) return;
    let tl = world.getTimeline();
    const pairs: Array<
      [keyof Transform['position'], 'position.x' | 'position.y' | 'position.z', string]
    > = [
      ['x', 'position.x', 'X'],
      ['y', 'position.y', 'Y'],
      ['z', 'position.z', 'Z'],
    ];
    for (const [axis, prop, shortLabel] of pairs) {
      tl = upsertKeyframe(tl, {
        targetType: 'entity',
        targetId: entity.id,
        property: prop,
        label: `${entity.name} [${shortLabel}]`,
        time: playheadTime,
        value: entity.transform.position[axis],
        easing: 'smooth',
      });
    }
    tl = upsertKeyframe(tl, {
      targetType: 'entity',
      targetId: entity.id,
      property: 'rotation.y',
      label: `${entity.name} [RotY]`,
      time: playheadTime,
      value: entity.transform.rotation.y,
      easing: 'smooth',
    });
    world.setTimeline(tl);
    setTimelineOpen(true);
    markDirty();
  };

  const handleKeyframeActiveCamera = () => {
    const world = worldRef.current;
    const engine = engineRef.current;
    if (!world || !engine || !activeDirectorCamera) return;
    const pose = engine.getCurrentCameraPose();
    let tl = world.getTimeline();
    for (const axis of ['x', 'y', 'z'] as const) {
      tl = upsertKeyframe(tl, {
        targetType: 'camera',
        targetId: activeDirectorCamera.id,
        property: `position.${axis}`,
        label: `${activeDirectorCamera.name} [${axis.toUpperCase()}]`,
        time: playheadTime,
        value: pose.position[axis],
        easing: 'smooth',
      });
    }
    tl = upsertKeyframe(tl, {
      targetType: 'camera',
      targetId: activeDirectorCamera.id,
      property: 'fov',
      label: `${activeDirectorCamera.name} [FOV]`,
      time: playheadTime,
      value: pose.fov,
      easing: 'smooth',
    });
    world.setTimeline(tl);
    setTimelineOpen(true);
    markDirty();
  };

  const handleKeyframeSun = () => {
    const world = worldRef.current;
    if (!world) return;
    const tl = upsertKeyframe(world.getTimeline(), {
      targetType: 'environment',
      targetId: 'sun',
      property: 'sunElevation',
      label: 'Sun · Elevation',
      time: playheadTime,
      value: world.getEnvironment().sunElevation,
      easing: 'smooth',
    });
    world.setTimeline(tl);
    setTimelineOpen(true);
    markDirty();
  };

  const worldBounds = worldRef.current?.getWorldBounds() ?? {
    minX: 0,
    maxX: 0,
    minY: 0,
    maxY: 0,
    minZ: 0,
    maxZ: 0,
    allocatedChunks: 0,
    entityCount: 0,
  };
  const resourceStats = resourcesRef.current?.getStats() ?? {
    geometries: 0,
    materials: 0,
    textures: 0,
    totalRefs: 0,
    disposedCount: 0,
  };

  return (
    <div
      className="h-screen w-screen flex flex-col bg-[#0d0f13] text-neutral-100 overflow-hidden"
      data-entity-count={entities.length}
      data-allocated-chunks={worldBounds.allocatedChunks}
    >
      <TopBar
        projectName={projectMeta.name}
        onRenameProject={(name) => {
          setProjectMeta((m) => ({ ...m, name }));
          markDirty();
        }}
        saveStatus={saveStatus}
        canUndo={canUndo}
        canRedo={canRedo}
        onUndo={() => {
          historyRef.current?.undo();
          markDirty();
        }}
        onRedo={() => {
          historyRef.current?.redo();
          markDirty();
        }}
        gizmoMode={gizmoMode}
        onChangeGizmoMode={(m) => {
          setGizmoMode(m);
          engineRef.current?.setGizmoMode(m);
        }}
        settings={engineSettings}
        onUpdateSettings={(patch) => {
          setEngineSettings((prev) => {
            const next = { ...prev, ...patch };
            engineRef.current?.updateSettings(next);
            return next;
          });
          markDirty();
        }}
        projectionMode={projectionMode}
        onToggleProjection={() => {
          const next = projectionMode === 'perspective' ? 'orthographic' : 'perspective';
          setProjectionMode(next);
          engineRef.current?.setProjectionMode(next);
        }}
        leftOpen={leftOpen}
        rightOpen={rightOpen}
        timelineOpen={timelineOpen}
        onToggleLeft={() => setLeftOpen((v) => !v)}
        onToggleRight={() => setRightOpen((v) => !v)}
        onToggleTimeline={() => setTimelineOpen((v) => !v)}
        aspectOverlay={aspectOverlay}
        onChangeAspectOverlay={setAspectOverlay}
        onSaveNow={() => saveNow(true)}
        onOpenProjectModal={() => setProjectModalOpen(true)}
        onOpenExportModal={() => setExportModalOpen(true)}
      />

      {/* Main Studio Workspace */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {leftOpen && (
          <LeftStudioPanel
            activeTab={leftTab}
            onChangeTab={setLeftTab}
            assets={assets}
            tools={tools}
            extensions={extensions}
            activePlacementAssetId={activePlacementAsset?.id ?? null}
            onSelectPlacementAsset={setActivePlacementAsset}
            onQuickSpawnOrigin={(asset) => {
              const world = worldRef.current;
              if (!world) return;
              // Offset automatically if an entity already sits near origin
              const existingCount = world.getEntityCount();
              const offset = existingCount === 0 ? 0 : 0;
              spawnEntity(asset, { x: offset, y: 0, z: offset });
            }}
            favorites={favorites}
            onToggleFavorite={(id) =>
              setFavorites((prev) => {
                const next = new Set(prev);
                if (next.has(id)) next.delete(id);
                else next.add(id);
                return next;
              })
            }
            entities={entities}
            selectedEntityIds={selectedIds}
            onSelectEntity={(id) => {
              setSelectedIds([id]);
              engineRef.current?.setSelectedEntityIds([id]);
            }}
            onToggleEntityVisibility={(id) => {
              const ent = worldRef.current?.getEntity(id);
              if (ent) {
                worldRef.current?.updateEntity(id, { visible: !ent.visible });
                markDirty();
              }
            }}
            onToggleEntityLock={(id) => {
              const ent = worldRef.current?.getEntity(id);
              if (ent) {
                worldRef.current?.updateEntity(id, { locked: !ent.locked });
                markDirty();
              }
            }}
            onDeleteEntity={(id) => {
              const ent = worldRef.current?.getEntity(id);
              if (!ent || !historyRef.current || !worldRef.current) return;
              const copy = structuredClone(ent);
              historyRef.current.execute({
                label: `Delete ${copy.name}`,
                execute: () => worldRef.current?.removeEntity(copy.id),
                undo: () => worldRef.current?.addEntity(copy),
              });
              markDirty();
            }}
            directorCameras={directorCameras}
            activeDirectorCameraId={activeDirectorCamId}
            onAddDirectorCamera={() => {
              const world = worldRef.current;
              const engine = engineRef.current;
              if (!world || !engine) return;
              const pose = engine.getCurrentCameraPose();
              const cam: DirectorCamera = {
                id: `cam_${Date.now().toString(36)}`,
                name: `Shot ${world.getDirectorCameras().length + 1}`,
                position: pose.position,
                target: pose.target,
                fov: pose.fov,
                aspectPreset: aspectOverlay === 'none' ? '9:16' : aspectOverlay,
              };
              world.addDirectorCamera(cam);
              world.setActiveDirectorCameraId(cam.id);
              markDirty();
            }}
            onActivateDirectorCamera={(id) => {
              const world = worldRef.current;
              const engine = engineRef.current;
              if (!world || !engine) return;
              world.setActiveDirectorCameraId(id);
              if (id) {
                const cam = world.getDirectorCameras().find((c) => c.id === id);
                if (cam) engine.lookThroughDirectorCamera(cam);
              }
            }}
            onDeleteDirectorCamera={(id) => {
              worldRef.current?.removeDirectorCamera(id);
              markDirty();
            }}
            onToggleExtension={async (id, enable) => {
              const reg = extensionsRef.current;
              if (!reg) return;
              if (enable) await reg.activate(id);
              else await reg.disable(id);
              markDirty();
            }}
            onUninstallExtension={async (id) => {
              await extensionsRef.current?.uninstall(id);
              markDirty();
            }}
            onInstallCustomExtensionJson={(jsonText) => {
              const reg = extensionsRef.current;
              if (!reg) return { ok: false, error: 'Registry unavailable.' };
              try {
                const pkg = JSON.parse(jsonText) as CustomExtensionPackage;
                reg.installCustomPackage(pkg);
                reg.activate(pkg.manifest.id);
                markDirty();
                return { ok: true };
              } catch (err) {
                return { ok: false, error: err instanceof Error ? err.message : String(err) };
              }
            }}
            environment={environment}
            onUpdateEnvironment={(patch) => {
              worldRef.current?.setEnvironment(patch);
              markDirty();
            }}
            worldBounds={worldBounds}
            resourceStats={resourceStats}
          />
        )}

        {/* Central 3D Viewport */}
        <main className="flex-1 min-w-0 relative bg-[#0b0d11] overflow-hidden">
          <div
            ref={viewportMountRef}
            className="w-full h-full"
            aria-label="NOVERA 3D World Viewport"
          />

          {/* Aspect Ratio Safe-Zone Framing Overlay (Reels 9:16 / 16:9 / 1:1) */}
          {aspectOverlay !== 'none' && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
              <div
                className="border-2 border-amber-400/75 shadow-[0_0_0_9999px_rgba(0,0,0,0.45)] relative"
                style={{
                  aspectRatio: aspectOverlay.replace(':', ' / '),
                  height: aspectOverlay === '9:16' ? '88%' : undefined,
                  width: aspectOverlay === '16:9' ? '82%' : undefined,
                  maxHeight: '90%',
                  maxWidth: '90%',
                }}
              >
                <span className="absolute top-2 left-2 px-1.5 py-0.5 bg-black/75 text-[10px] font-mono-tabular text-amber-300 rounded">
                  {aspectOverlay} Safe Frame
                </span>
              </div>
            </div>
          )}

          {/* Subtle Empty-World Hint (vanishes as soon as first object is added) */}
          {entities.length === 0 && !activePlacementAsset && (
            <div className="pointer-events-none absolute top-4 left-1/2 -translate-x-1/2 bg-[#14171f]/90 border border-white/10 rounded-md px-3.5 py-2 text-xs text-neutral-300 text-center max-w-md">
              World is empty. Select a Terrain patch or Asset from the left panel to begin building.
            </div>
          )}

          {/* Contextual Placement Feedback Pill-Free Banner */}
          {activePlacementAsset && (
            <div className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 bg-[#14171f]/95 border border-white/15 rounded-md px-3.5 py-2 text-xs flex items-center gap-3">
              <span className="font-semibold text-white">
                Placing: {activePlacementAsset.name}
              </span>
              <span className="text-neutral-400 font-mono-tabular">
                {hoverPlacement
                  ? hoverPlacement.valid
                    ? `(${hoverPlacement.position.x.toFixed(1)}, ${hoverPlacement.position.y.toFixed(1)}, ${hoverPlacement.position.z.toFixed(1)})`
                    : hoverPlacement.reason
                  : 'Move cursor over a surface to place'}
              </span>
            </div>
          )}

          {/* Subtle Corner Viewport Readout */}
          <div className="pointer-events-none absolute bottom-2 right-3 text-[11px] font-mono-tabular text-neutral-500">
            {entities.length} obj · {worldBounds.allocatedChunks} chunks · {viewportStats.drawCalls} calls
          </div>
        </main>

        {rightOpen && (
          <RightInspector
            selectedEntities={selectedEntities}
            getAssetDefinition={(id) => extensionsRef.current?.getAsset(id)}
            getExtensionStatus={(id) => extensionsRef.current?.getExtensionStatus(id) ?? null}
            onUpdateTransform={(id, transform) => {
              const world = worldRef.current;
              const history = historyRef.current;
              const current = world?.getEntity(id);
              if (!world || !history || !current) return;
              const before = structuredClone(current.transform);
              history.execute({
                label: 'Edit Transform',
                execute: () => world.updateEntityTransform(id, transform),
                undo: () => world.updateEntityTransform(id, before),
              });
              markDirty();
            }}
            onUpdateEntity={(id, patch) => {
              worldRef.current?.updateEntity(id, patch);
              markDirty();
            }}
            onDropToSurface={handleDropToSurface}
            onFocusSelected={() => engineRef.current?.focusSelected()}
            onDuplicateSelected={handleDuplicateSelected}
            onDeleteSelected={handleDeleteSelected}
            onKeyframeEntity={handleKeyframeEntity}
          />
        )}
      </div>

      {timelineOpen && (
        <BottomTimeline
          timeline={timeline}
          playheadTime={playheadTime}
          isPlaying={isPlaying}
          onTogglePlay={() => {
            const next = !isPlaying;
            setIsPlaying(next);
            engineRef.current?.setTimelinePlayback(next, playheadTime);
          }}
          onScrub={(t) => {
            setIsPlaying(false);
            setPlayheadTime(t);
            engineRef.current?.setTimelinePlayback(false, t);
          }}
          onStepFrame={(dir) => {
            setIsPlaying(false);
            const step = 1 / timeline.fps;
            const next = Math.max(0, Math.min(timeline.duration, playheadTime + dir * step));
            setPlayheadTime(next);
            engineRef.current?.setTimelinePlayback(false, next);
          }}
          onChangeDuration={(dur) => {
            const world = worldRef.current;
            if (!world) return;
            world.setTimeline({ ...world.getTimeline(), duration: dur });
            markDirty();
          }}
          selectedEntity={selectedEntities.length === 1 ? selectedEntities[0] : null}
          activeDirectorCamera={activeDirectorCamera}
          onKeyframeSelectedEntity={() => {
            if (selectedEntities.length === 1) handleKeyframeEntity(selectedEntities[0]);
          }}
          onKeyframeActiveCamera={handleKeyframeActiveCamera}
          onKeyframeSunElevation={handleKeyframeSun}
          onDeleteKeyframe={(trackId, kfId) => {
            const world = worldRef.current;
            if (!world) return;
            world.setTimeline(removeKeyframe(world.getTimeline(), trackId, kfId));
            markDirty();
          }}
        />
      )}

      <ExportModal
        open={exportModalOpen}
        onClose={() => setExportModalOpen(false)}
        engine={engineRef.current}
        directorCameras={directorCameras}
        defaultDuration={timeline.duration}
      />

      <ProjectModal
        open={projectModalOpen}
        onClose={() => setProjectModalOpen(false)}
        storage={storageRef.current}
        currentProject={buildProjectDocument()}
        onCreateEmptyWorld={() => {
          const empty = createEmptyProjectDocument('NOVERA World');
          loadProjectDocument(empty);
        }}
        onLoadProjectDocument={loadProjectDocument}
        onExportJson={() => {
          const json = storageRef.current.serializeToJsonString(buildProjectDocument());
          const blob = new Blob([json], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `${projectMeta.name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}.novera.json`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }}
      />
    </div>
  );
}
