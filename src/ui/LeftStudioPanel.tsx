import {
  Camera,
  Eye,
  EyeOff,
  Lock,
  Plus,
  Puzzle,
  Search,
  Star,
  Trash2,
  Unlock,
  Wrench,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import type { ResourceStats } from '../core/resources/ResourceManager';
import type {
  DirectorCamera,
  EnvironmentConfig,
  WorldBounds,
  WorldEntity,
} from '../core/types';
import type {
  AssetDefinition,
  ExtensionToolDefinition,
} from '../extensions/ExtensionAPI';
import type { ExtensionRecord } from '../extensions/ExtensionRegistry';

export type LeftTab = 'assets' | 'outliner' | 'extensions' | 'world';

interface LeftStudioPanelProps {
  activeTab: LeftTab;
  onChangeTab: (tab: LeftTab) => void;
  assets: AssetDefinition[];
  tools: ExtensionToolDefinition[];
  extensions: ExtensionRecord[];
  activePlacementAssetId: string | null;
  onSelectPlacementAsset: (asset: AssetDefinition | null) => void;
  onQuickSpawnOrigin: (asset: AssetDefinition) => void;
  favorites: Set<string>;
  onToggleFavorite: (assetId: string) => void;
  entities: WorldEntity[];
  selectedEntityIds: string[];
  onSelectEntity: (id: string) => void;
  onToggleEntityVisibility: (id: string) => void;
  onToggleEntityLock: (id: string) => void;
  onDeleteEntity: (id: string) => void;
  directorCameras: DirectorCamera[];
  activeDirectorCameraId: string | null;
  onAddDirectorCamera: () => void;
  onActivateDirectorCamera: (id: string | null) => void;
  onDeleteDirectorCamera: (id: string) => void;
  onToggleExtension: (id: string, enable: boolean) => void;
  onUninstallExtension: (id: string) => void;
  onInstallCustomExtensionJson: (jsonText: string) => { ok: boolean; error?: string };
  environment: EnvironmentConfig;
  onUpdateEnvironment: (patch: Partial<EnvironmentConfig>) => void;
  worldBounds: WorldBounds;
  resourceStats: ResourceStats;
}

const SAMPLE_CUSTOM_EXTENSION_JSON = JSON.stringify(
  {
    manifest: {
      id: 'creator.custom-monument',
      name: 'Community Monument Pack',
      version: '1.0.0',
      apiVersion: '1.0.0',
      author: 'Studio Creator',
      description: 'Custom monument asset installed dynamically via JSON Extension Package.',
      categories: ['Landmarks'],
      capabilities: ['assets', 'lighting'],
    },
    assets: [
      {
        id: 'novera-obelisk',
        name: 'Civic Plaza Obelisk',
        category: 'Landmarks',
        description: 'Stepped stone pedestal with brushed bronze obelisk spire.',
        iconColor: '#d97706',
        footprint: { x: 3.2, y: 8.5, z: 3.2 },
        pivot: 'bottom-center',
        parts: [
          {
            kind: 'box',
            args: [3.2, 0.7, 3.2],
            position: { x: 0, y: 0.35, z: 0 },
            rotation: { x: 0, y: 0, z: 0 },
            scale: { x: 1, y: 1, z: 1 },
            color: '#475569',
            roughness: 0.85,
            metalness: 0.08,
          },
          {
            kind: 'box',
            args: [1.8, 1.2, 1.8],
            position: { x: 0, y: 1.3, z: 0 },
            rotation: { x: 0, y: 0, z: 0 },
            scale: { x: 1, y: 1, z: 1 },
            color: '#64748b',
            roughness: 0.78,
            metalness: 0.1,
          },
          {
            kind: 'cylinder',
            args: [0.32, 0.68, 5.4, 4],
            position: { x: 0, y: 4.6, z: 0 },
            rotation: { x: 0, y: Math.PI / 4, z: 0 },
            scale: { x: 1, y: 1, z: 1 },
            color: '#cbd5e1',
            roughness: 0.28,
            metalness: 0.75,
          },
          {
            kind: 'cone',
            args: [0.34, 0.9, 4],
            position: { x: 0, y: 7.75, z: 0 },
            rotation: { x: 0, y: Math.PI / 4, z: 0 },
            scale: { x: 1, y: 1, z: 1 },
            color: '#f59e0b',
            roughness: 0.22,
            metalness: 0.85,
            emissive: '#f59e0b',
            emissiveIntensity: 0.25,
          },
        ],
        localLights: [
          {
            id: 'obelisk-uplight',
            type: 'point',
            color: '#fbbf24',
            intensity: 4,
            distance: 14,
            decay: 2,
            offset: { x: 0, y: 2.2, z: 1.4 },
            enabled: true,
          },
        ],
      },
    ],
  },
  null,
  2,
);

export function LeftStudioPanel(props: LeftStudioPanelProps) {
  const {
    activeTab,
    onChangeTab,
    assets,
    tools,
    extensions,
    activePlacementAssetId,
    onSelectPlacementAsset,
    onQuickSpawnOrigin,
    favorites,
    onToggleFavorite,
    entities,
    selectedEntityIds,
    onSelectEntity,
    onToggleEntityVisibility,
    onToggleEntityLock,
    onDeleteEntity,
    directorCameras,
    activeDirectorCameraId,
    onAddDirectorCamera,
    onActivateDirectorCamera,
    onDeleteDirectorCamera,
    onToggleExtension,
    onUninstallExtension,
    onInstallCustomExtensionJson,
    environment,
    onUpdateEnvironment,
    worldBounds,
    resourceStats,
  } = props;

  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [showCustomInstaller, setShowCustomInstaller] = useState(false);
  const [customJson, setCustomJson] = useState(SAMPLE_CUSTOM_EXTENSION_JSON);
  const [installError, setInstallError] = useState<string | null>(null);

  const categories = useMemo(() => {
    const cats = new Set<string>(['All', 'Favorites']);
    for (const a of assets) cats.add(a.category);
    return Array.from(cats);
  }, [assets]);

  const filteredAssets = useMemo(() => {
    const q = search.trim().toLowerCase();
    return assets.filter((a) => {
      if (selectedCategory === 'Favorites' && !favorites.has(a.id)) return false;
      if (
        selectedCategory !== 'All' &&
        selectedCategory !== 'Favorites' &&
        a.category !== selectedCategory
      ) {
        return false;
      }
      if (!q) return true;
      return (
        a.name.toLowerCase().includes(q) ||
        a.category.toLowerCase().includes(q) ||
        a.description.toLowerCase().includes(q)
      );
    });
  }, [assets, search, selectedCategory, favorites]);

  const handleInstallCustom = () => {
    const res = onInstallCustomExtensionJson(customJson);
    if (!res.ok) {
      setInstallError(res.error ?? 'Failed to install extension.');
    } else {
      setInstallError(null);
      setShowCustomInstaller(false);
    }
  };

  return (
    <aside
      aria-label="Studio Library and World Panel"
      className="w-72 shrink-0 bg-[#12151b] border-r border-white/[0.08] flex flex-col min-h-0 select-none"
    >
      {/* Segmented Panel Tabs */}
      <nav aria-label="Left panel sections" className="grid grid-cols-4 border-b border-white/[0.08] bg-[#0e1116]">
        {(
          [
            { id: 'assets', label: 'Assets' },
            { id: 'outliner', label: 'World' },
            { id: 'extensions', label: 'Plugins' },
            { id: 'world', label: 'Sky/Env' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => onChangeTab(tab.id)}
            className={`py-2 text-xs font-medium border-b-2 transition-colors whitespace-nowrap ${
              activeTab === tab.id
                ? 'border-blue-500 text-white bg-[#151922]'
                : 'border-transparent text-neutral-400 hover:text-neutral-200'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </nav>

      {/* Tab Body */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {activeTab === 'assets' && (
          <>
            <div className="relative">
              <Search
                className="w-3.5 h-3.5 text-neutral-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <label htmlFor="asset-search-input" className="sr-only">
                Search assets
              </label>
              <input
                id="asset-search-input"
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search assets or surfaces..."
                className="w-full bg-[#0d0f13] border border-white/[0.08] rounded-md pl-8 pr-3 py-1.5 text-xs text-neutral-200 placeholder:text-neutral-500 focus:outline-none focus:border-blue-500/70"
              />
            </div>

            <div className="flex flex-wrap gap-1">
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-2 py-1 rounded text-[11px] font-medium whitespace-nowrap transition-colors ${
                    selectedCategory === cat
                      ? 'bg-blue-600 text-white'
                      : 'bg-[#1a1f28] text-neutral-300 hover:bg-[#232936]'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>

            {activePlacementAssetId && (
              <div className="bg-blue-950/50 border border-blue-500/40 rounded-md p-2 flex items-center justify-between gap-2">
                <span className="text-[11px] text-blue-200">
                  Click in viewport to place · R to rotate · Esc to exit
                </span>
                <button
                  type="button"
                  onClick={() => onSelectPlacementAsset(null)}
                  className="text-[11px] font-medium px-2 py-0.5 rounded bg-blue-600 text-white shrink-0"
                >
                  Done
                </button>
              </div>
            )}

            <div className="space-y-2">
              {filteredAssets.length === 0 ? (
                <p className="text-xs text-neutral-400 py-6 text-center">
                  No active assets match this filter. Enable extensions in the Plugins tab to add assets.
                </p>
              ) : (
                filteredAssets.map((asset) => {
                  const isPlacing = activePlacementAssetId === asset.id;
                  const isFav = favorites.has(asset.id);
                  return (
                    <div
                      key={asset.id}
                      className={`rounded-md border p-2.5 transition-colors ${
                        isPlacing
                          ? 'bg-[#1a2232] border-blue-500/70'
                          : 'bg-[#161a22] border-white/[0.07] hover:border-white/15'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-3.5 h-3.5 rounded-sm shrink-0 border border-white/15"
                            style={{ backgroundColor: asset.iconColor }}
                            aria-hidden="true"
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-neutral-100 truncate">
                              {asset.name}
                            </div>
                            <div className="text-[11px] text-neutral-400 font-mono-tabular">
                              {asset.category} · {asset.footprint.x}×{asset.footprint.z}m
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => onToggleFavorite(asset.id)}
                          aria-label={`Favorite ${asset.name}`}
                          className="p-1 text-neutral-400 hover:text-amber-400 shrink-0"
                        >
                          <Star
                            className={`w-3.5 h-3.5 ${
                              isFav ? 'fill-amber-400 text-amber-400' : ''
                            }`}
                          />
                        </button>
                      </div>
                      <p className="text-[11px] text-neutral-400 mt-1.5 leading-snug">
                        {asset.description}
                      </p>
                      <div className="mt-2 flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            onSelectPlacementAsset(isPlacing ? null : asset)
                          }
                          aria-label={`Place ${asset.name} in world`}
                          className={`flex-1 py-1 px-2 rounded text-[11px] font-medium transition-colors ${
                            isPlacing
                              ? 'bg-blue-600 text-white'
                              : 'bg-[#222834] hover:bg-blue-600 text-neutral-100'
                          }`}
                        >
                          {isPlacing ? 'Placing...' : 'Place in World'}
                        </button>
                        {asset.surfaceCapabilities && asset.surfaceCapabilities.length > 0 && (
                          <button
                            type="button"
                            onClick={() => onQuickSpawnOrigin(asset)}
                            aria-label={`Add ${asset.name} at origin`}
                            title="Place immediately at (0,0,0)"
                            className="py-1 px-2 rounded text-[11px] font-medium bg-[#1e232d] hover:bg-[#2a3140] text-neutral-200 border border-white/[0.08] whitespace-nowrap"
                          >
                            + Origin
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </>
        )}

        {activeTab === 'outliner' && (
          <>
            {/* Director Cameras */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-neutral-200">Director Cameras</h2>
                <button
                  type="button"
                  onClick={onAddDirectorCamera}
                  className="px-2 py-1 rounded text-[11px] font-medium bg-[#1e2430] hover:bg-[#283040] text-neutral-100 flex items-center gap-1"
                >
                  <Plus className="w-3 h-3" />
                  <span>Shot Cam</span>
                </button>
              </div>

              {directorCameras.length === 0 ? (
                <p className="text-[11px] text-neutral-400">
                  No director cameras yet. Frame a shot and click Shot Cam.
                </p>
              ) : (
                <div className="space-y-1">
                  {directorCameras.map((cam) => {
                    const active = activeDirectorCameraId === cam.id;
                    return (
                      <div
                        key={cam.id}
                        className={`flex items-center justify-between gap-1 px-2 py-1.5 rounded border text-xs ${
                          active
                            ? 'bg-amber-500/15 border-amber-500/40 text-amber-200'
                            : 'bg-[#161a22] border-white/[0.06] text-neutral-200'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => onActivateDirectorCamera(active ? null : cam.id)}
                          className="flex items-center gap-1.5 min-w-0 flex-1 text-left"
                        >
                          <Camera className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate">{cam.name}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteDirectorCamera(cam.id)}
                          aria-label={`Delete ${cam.name}`}
                          className="p-1 text-neutral-400 hover:text-red-400"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="h-px bg-white/[0.08]" />

            {/* Placed World Entities */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-neutral-200">
                  Scene Objects ({entities.length})
                </h2>
              </div>

              {entities.length === 0 ? (
                <p className="text-[11px] text-neutral-400 py-4 text-center">
                  World is empty. Place terrain, roads, or buildings from the Assets tab.
                </p>
              ) : (
                <div className="space-y-1">
                  {entities.map((ent) => {
                    const selected = selectedEntityIds.includes(ent.id);
                    return (
                      <div
                        key={ent.id}
                        className={`flex items-center justify-between gap-1 px-2 py-1.5 rounded border text-xs ${
                          selected
                            ? 'bg-blue-600/20 border-blue-500/60 text-white'
                            : 'bg-[#161a22] border-white/[0.06] text-neutral-300 hover:border-white/15'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => onSelectEntity(ent.id)}
                          className="flex-1 min-w-0 text-left truncate"
                        >
                          {ent.name}
                        </button>
                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => onToggleEntityVisibility(ent.id)}
                            aria-label={`Toggle visibility for ${ent.name}`}
                            className="p-1 text-neutral-400 hover:text-white"
                          >
                            {ent.visible ? (
                              <Eye className="w-3 h-3" />
                            ) : (
                              <EyeOff className="w-3 h-3 text-neutral-600" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => onToggleEntityLock(ent.id)}
                            aria-label={`Toggle lock for ${ent.name}`}
                            className="p-1 text-neutral-400 hover:text-white"
                          >
                            {ent.locked ? (
                              <Lock className="w-3 h-3 text-amber-400" />
                            ) : (
                              <Unlock className="w-3 h-3" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteEntity(ent.id)}
                            aria-label={`Delete ${ent.name}`}
                            className="p-1 text-neutral-400 hover:text-red-400"
                          >
                            <Trash2 className="w-3 h-3" />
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

        {activeTab === 'extensions' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold text-neutral-200">
                Installed Extensions ({extensions.length})
              </h2>
              <button
                type="button"
                onClick={() => setShowCustomInstaller((s) => !s)}
                className="px-2 py-1 rounded text-[11px] font-medium bg-[#1e2430] hover:bg-[#283040] text-neutral-100 flex items-center gap-1"
              >
                <Puzzle className="w-3 h-3" />
                <span>Install JSON</span>
              </button>
            </div>

            {showCustomInstaller && (
              <div className="bg-[#0e1116] border border-white/10 rounded-md p-2.5 space-y-2">
                <label
                  htmlFor="custom-ext-json"
                  className="block text-[11px] font-medium text-neutral-200"
                >
                  Custom Extension Package JSON
                </label>
                <textarea
                  id="custom-ext-json"
                  value={customJson}
                  onChange={(e) => setCustomJson(e.target.value)}
                  rows={8}
                  className="w-full bg-[#090b0f] border border-white/10 rounded p-2 text-[11px] font-mono-tabular text-neutral-200 focus:outline-none focus:border-blue-500"
                />
                {installError && (
                  <p className="text-[11px] text-red-400">{installError}</p>
                )}
                <div className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => setShowCustomInstaller(false)}
                    className="px-2.5 py-1 rounded text-[11px] text-neutral-300 hover:bg-white/5"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleInstallCustom}
                    className="px-2.5 py-1 rounded text-[11px] font-medium bg-blue-600 hover:bg-blue-500 text-white"
                  >
                    Install &amp; Activate
                  </button>
                </div>
              </div>
            )}

            <p className="text-[11px] text-neutral-400 leading-snug">
              Disabling an extension removes its tools and asset templates while preserving all objects already placed in your project.
            </p>

            <div className="space-y-2">
              {extensions.map((ext) => {
                const isActive = ext.status === 'active';
                return (
                  <div
                    key={ext.manifest.id}
                    className="bg-[#161a22] border border-white/[0.07] rounded-md p-2.5 space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-neutral-100 truncate">
                          {ext.manifest.name}
                        </div>
                        <div className="text-[11px] text-neutral-400 font-mono-tabular">
                          {ext.manifest.version} · {ext.assetCount} assets · {ext.toolCount} tools
                        </div>
                      </div>
                      <span
                        className={`text-[11px] font-medium shrink-0 ${
                          isActive
                            ? 'text-emerald-400'
                            : ext.status === 'error'
                              ? 'text-red-400'
                              : 'text-neutral-500'
                        }`}
                      >
                        {isActive ? 'Active' : ext.status === 'error' ? 'Error' : 'Disabled'}
                      </span>
                    </div>
                    <p className="text-[11px] text-neutral-400 leading-snug">
                      {ext.manifest.description}
                    </p>
                    {ext.errorMessage && (
                      <p className="text-[11px] text-red-400">{ext.errorMessage}</p>
                    )}
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onToggleExtension(ext.manifest.id, !isActive)}
                        aria-label={`${isActive ? 'Disable' : 'Enable'} ${ext.manifest.name}`}
                        className={`flex-1 py-1 px-2 rounded text-[11px] font-medium ${
                          isActive
                            ? 'bg-[#232833] hover:bg-[#2d3342] text-neutral-200'
                            : 'bg-blue-600 hover:bg-blue-500 text-white'
                        }`}
                      >
                        {isActive ? 'Disable' : 'Enable'}
                      </button>
                      {!ext.builtIn && (
                        <button
                          type="button"
                          onClick={() => onUninstallExtension(ext.manifest.id)}
                          aria-label={`Uninstall ${ext.manifest.name}`}
                          className="py-1 px-2 rounded text-[11px] font-medium bg-red-950/60 hover:bg-red-900/70 text-red-200 border border-red-500/20"
                        >
                          Uninstall
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {activeTab === 'world' && (
          <div className="space-y-4">
            {/* Extension Tools */}
            {tools.length > 0 && (
              <div className="space-y-1.5">
                <h2 className="text-xs font-semibold text-neutral-200 flex items-center gap-1.5">
                  <Wrench className="w-3.5 h-3.5 text-neutral-400" />
                  <span>Extension Tools</span>
                </h2>
                <div className="space-y-1">
                  {tools.map((tool) => (
                    <button
                      key={tool.id}
                      type="button"
                      onClick={tool.action}
                      title={tool.description}
                      className="w-full text-left px-2.5 py-1.5 rounded bg-[#161a22] hover:bg-[#202633] border border-white/[0.07] text-xs text-neutral-200 transition-colors"
                    >
                      {tool.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="h-px bg-white/[0.08]" />

            {/* Core Global Environment */}
            <div className="space-y-2.5">
              <h2 className="text-xs font-semibold text-neutral-200">
                Global Lighting &amp; Sky
              </h2>

              <label className="flex items-center justify-between text-xs text-neutral-300">
                <span>Procedural Sky Dome</span>
                <input
                  type="checkbox"
                  checked={environment.skyDomeEnabled}
                  onChange={(e) =>
                    onUpdateEnvironment({
                      enabled: true,
                      skyDomeEnabled: e.target.checked,
                    })
                  }
                  className="accent-blue-500"
                />
              </label>

              <label className="flex items-center justify-between text-xs text-neutral-300">
                <span>Atmospheric Fog</span>
                <input
                  type="checkbox"
                  checked={environment.fogEnabled}
                  onChange={(e) =>
                    onUpdateEnvironment({
                      enabled: true,
                      fogEnabled: e.target.checked,
                    })
                  }
                  className="accent-blue-500"
                />
              </label>

              <label className="flex items-center justify-between text-xs text-neutral-300">
                <span>Sun Shadows</span>
                <input
                  type="checkbox"
                  checked={environment.shadowsEnabled}
                  onChange={(e) =>
                    onUpdateEnvironment({ shadowsEnabled: e.target.checked })
                  }
                  className="accent-blue-500"
                />
              </label>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px] text-neutral-400 font-mono-tabular">
                  <label htmlFor="sun-elev-range">Sun Elevation</label>
                  <span>{environment.sunElevation}°</span>
                </div>
                <input
                  id="sun-elev-range"
                  type="range"
                  min={-10}
                  max={85}
                  step={1}
                  value={environment.sunElevation}
                  onChange={(e) =>
                    onUpdateEnvironment({ sunElevation: Number(e.target.value) })
                  }
                  className="w-full accent-blue-500"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px] text-neutral-400 font-mono-tabular">
                  <label htmlFor="sun-azim-range">Sun Azimuth</label>
                  <span>{environment.sunAzimuth}°</span>
                </div>
                <input
                  id="sun-azim-range"
                  type="range"
                  min={0}
                  max={360}
                  step={5}
                  value={environment.sunAzimuth}
                  onChange={(e) =>
                    onUpdateEnvironment({ sunAzimuth: Number(e.target.value) })
                  }
                  className="w-full accent-blue-500"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px] text-neutral-400 font-mono-tabular">
                  <label htmlFor="exposure-range">Exposure</label>
                  <span>{environment.exposure.toFixed(2)}</span>
                </div>
                <input
                  id="exposure-range"
                  type="range"
                  min={0.5}
                  max={2.0}
                  step={0.05}
                  value={environment.exposure}
                  onChange={(e) =>
                    onUpdateEnvironment({ exposure: Number(e.target.value) })
                  }
                  className="w-full accent-blue-500"
                />
              </div>
            </div>

            <div className="h-px bg-white/[0.08]" />

            {/* Expandable Spatial Metrics */}
            <div className="space-y-1.5 text-[11px] font-mono-tabular text-neutral-400">
              <h2 className="text-xs font-sans font-semibold text-neutral-200">
                Spatial World State
              </h2>
              <div className="flex justify-between">
                <span>Allocated Chunks (64m)</span>
                <span className="text-neutral-200">{worldBounds.allocatedChunks}</span>
              </div>
              <div className="flex justify-between">
                <span>Active Entities</span>
                <span className="text-neutral-200">{worldBounds.entityCount}</span>
              </div>
              <div className="flex justify-between">
                <span>X Span</span>
                <span className="text-neutral-200">
                  {worldBounds.minX.toFixed(0)}m .. {worldBounds.maxX.toFixed(0)}m
                </span>
              </div>
              <div className="flex justify-between">
                <span>Z Span</span>
                <span className="text-neutral-200">
                  {worldBounds.minZ.toFixed(0)}m .. {worldBounds.maxZ.toFixed(0)}m
                </span>
              </div>
              <div className="flex justify-between">
                <span>Shared GPU Resources</span>
                <span className="text-neutral-200">
                  {resourceStats.geometries}G · {resourceStats.materials}M
                </span>
              </div>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
