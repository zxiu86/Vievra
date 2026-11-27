import {
  AlertTriangle,
  Copy,
  Crosshair,
  KeyRound,
  Lightbulb,
  Trash2,
} from 'lucide-react';
import type { Transform, WorldEntity } from '../core/types';
import type { AssetDefinition } from '../extensions/ExtensionAPI';
import type { ExtensionStatus } from '../extensions/ExtensionRegistry';

interface RightInspectorProps {
  selectedEntities: WorldEntity[];
  getAssetDefinition: (assetId: string) => AssetDefinition | undefined;
  getExtensionStatus: (extId: string) => ExtensionStatus | null;
  onUpdateTransform: (id: string, transform: Transform) => void;
  onUpdateEntity: (id: string, patch: Partial<WorldEntity>) => void;
  onDropToSurface: (id: string) => void;
  onFocusSelected: () => void;
  onDuplicateSelected: () => void;
  onDeleteSelected: () => void;
  onKeyframeEntity: (entity: WorldEntity) => void;
}

const RAD2DEG = 180 / Math.PI;
const DEG2RAD = Math.PI / 180;

export function RightInspector(props: RightInspectorProps) {
  const {
    selectedEntities,
    getAssetDefinition,
    getExtensionStatus,
    onUpdateTransform,
    onUpdateEntity,
    onDropToSurface,
    onFocusSelected,
    onDuplicateSelected,
    onDeleteSelected,
    onKeyframeEntity,
  } = props;

  if (selectedEntities.length === 0) {
    return (
      <aside
        aria-label="Object Inspector"
        className="w-72 shrink-0 bg-[#12151b] border-l border-white/[0.08] p-4 flex flex-col justify-between select-none"
      >
        <div className="space-y-3">
          <h2 className="text-xs font-semibold text-neutral-200">Inspector</h2>
          <p className="text-xs text-neutral-400 leading-relaxed">
            No object selected. Click an object in the viewport or Outliner to edit its transform, materials, local lights, or extension properties.
          </p>
          <div className="bg-[#161a22] border border-white/[0.06] rounded-md p-3 space-y-1.5 text-[11px] text-neutral-400">
            <div className="font-semibold text-neutral-200">Viewport Controls</div>
            <div>Left-drag: Orbit camera</div>
            <div>Right-drag: Pan camera</div>
            <div>Scroll: Zoom in/out</div>
            <div>WASD / Q / E: Free fly</div>
            <div>F: Focus selected · Del: Remove</div>
          </div>
        </div>
        <div className="text-[11px] text-neutral-500">
          World starts empty by design.
        </div>
      </aside>
    );
  }

  if (selectedEntities.length > 1) {
    return (
      <aside
        aria-label="Multi-Selection Inspector"
        className="w-72 shrink-0 bg-[#12151b] border-l border-white/[0.08] p-4 space-y-4 select-none"
      >
        <div>
          <h2 className="text-xs font-semibold text-white">
            {selectedEntities.length} Objects Selected
          </h2>
          <p className="text-[11px] text-neutral-400 mt-1">
            Batch actions apply across all selected instances.
          </p>
        </div>
        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={onFocusSelected}
            className="w-full py-1.5 px-3 rounded bg-[#1b2029] hover:bg-[#252c38] text-xs text-neutral-100 flex items-center gap-2"
          >
            <Crosshair className="w-3.5 h-3.5" />
            <span>Focus Selection</span>
          </button>
          <button
            type="button"
            onClick={onDuplicateSelected}
            className="w-full py-1.5 px-3 rounded bg-[#1b2029] hover:bg-[#252c38] text-xs text-neutral-100 flex items-center gap-2"
          >
            <Copy className="w-3.5 h-3.5" />
            <span>Duplicate Selected</span>
          </button>
          <button
            type="button"
            onClick={onDeleteSelected}
            className="w-full py-1.5 px-3 rounded bg-red-950/60 hover:bg-red-900/70 border border-red-500/25 text-xs text-red-200 flex items-center gap-2"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Delete Selected</span>
          </button>
        </div>
      </aside>
    );
  }

  const entity = selectedEntities[0];
  const asset = getAssetDefinition(entity.assetId);
  const extStatus = getExtensionStatus(entity.extensionId);
  const isFallback = !asset || extStatus !== 'active';

  const updatePos = (axis: 'x' | 'y' | 'z', val: number) => {
    if (!Number.isFinite(val)) return;
    onUpdateTransform(entity.id, {
      ...entity.transform,
      position: { ...entity.transform.position, [axis]: val },
    });
  };

  const updateRotDeg = (axis: 'x' | 'y' | 'z', deg: number) => {
    if (!Number.isFinite(deg)) return;
    onUpdateTransform(entity.id, {
      ...entity.transform,
      rotation: { ...entity.transform.rotation, [axis]: deg * DEG2RAD },
    });
  };

  const updateScale = (axis: 'x' | 'y' | 'z', val: number) => {
    if (!Number.isFinite(val) || val <= 0.01) return;
    onUpdateTransform(entity.id, {
      ...entity.transform,
      scale: { ...entity.transform.scale, [axis]: val },
    });
  };

  return (
    <aside
      aria-label="Object Inspector"
      className="w-72 shrink-0 bg-[#12151b] border-l border-white/[0.08] flex flex-col min-h-0 select-none"
    >
      <div className="p-3 border-b border-white/[0.08] space-y-2">
        <label htmlFor="inspector-entity-name" className="sr-only">
          Object Name
        </label>
        <input
          id="inspector-entity-name"
          type="text"
          value={entity.name}
          onChange={(e) => onUpdateEntity(entity.id, { name: e.target.value })}
          className="w-full bg-[#0d0f13] border border-white/[0.08] rounded px-2.5 py-1.5 text-xs font-semibold text-white focus:outline-none focus:border-blue-500"
        />
        <div className="text-[11px] text-neutral-400 font-mono-tabular truncate">
          {entity.category} · {entity.extensionId}
        </div>

        {isFallback && (
          <div className="bg-amber-950/50 border border-amber-500/35 rounded p-2 flex items-start gap-2 text-[11px] text-amber-200">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-400" />
            <span>
              Source extension is {extStatus ?? 'uninstalled'}. Object preserved via project snapshot fallback.
            </span>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-4">
        {/* Quick Actions */}
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={onFocusSelected}
            className="py-1.5 px-2 rounded bg-[#1a1f28] hover:bg-[#242b38] text-[11px] font-medium text-neutral-200 flex items-center justify-center gap-1"
          >
            <Crosshair className="w-3 h-3" />
            <span>Focus</span>
          </button>
          <button
            type="button"
            onClick={() => onDropToSurface(entity.id)}
            className="py-1.5 px-2 rounded bg-[#1a1f28] hover:bg-[#242b38] text-[11px] font-medium text-neutral-200"
          >
            Snap to Surface
          </button>
          <button
            type="button"
            onClick={onDuplicateSelected}
            className="py-1.5 px-2 rounded bg-[#1a1f28] hover:bg-[#242b38] text-[11px] font-medium text-neutral-200 flex items-center justify-center gap-1"
          >
            <Copy className="w-3 h-3" />
            <span>Duplicate</span>
          </button>
          <button
            type="button"
            onClick={() => onKeyframeEntity(entity)}
            className="py-1.5 px-2 rounded bg-[#1a1f28] hover:bg-[#242b38] text-[11px] font-medium text-blue-300 flex items-center justify-center gap-1"
          >
            <KeyRound className="w-3 h-3" />
            <span>Keyframe</span>
          </button>
        </div>

        {/* Transform */}
        <div className="space-y-2.5">
          <h3 className="text-xs font-semibold text-neutral-200">Transform</h3>

          {/* Position */}
          <div className="space-y-1">
            <div className="text-[11px] text-neutral-400">Position (m)</div>
            <div className="grid grid-cols-3 gap-1.5">
              {(['x', 'y', 'z'] as const).map((axis) => (
                <label key={axis} className="flex items-center bg-[#0d0f13] border border-white/[0.08] rounded px-1.5 py-1 gap-1">
                  <span className="text-[10px] font-mono-tabular text-neutral-500 uppercase">
                    {axis}
                  </span>
                  <input
                    type="number"
                    step={0.5}
                    value={Number(entity.transform.position[axis].toFixed(2))}
                    onChange={(e) => updatePos(axis, parseFloat(e.target.value))}
                    className="w-full bg-transparent text-[11px] font-mono-tabular text-neutral-100 focus:outline-none"
                  />
                </label>
              ))}
            </div>
          </div>

          {/* Rotation */}
          <div className="space-y-1">
            <div className="text-[11px] text-neutral-400">Rotation (deg)</div>
            <div className="grid grid-cols-3 gap-1.5">
              {(['x', 'y', 'z'] as const).map((axis) => (
                <label key={axis} className="flex items-center bg-[#0d0f13] border border-white/[0.08] rounded px-1.5 py-1 gap-1">
                  <span className="text-[10px] font-mono-tabular text-neutral-500 uppercase">
                    {axis}
                  </span>
                  <input
                    type="number"
                    step={5}
                    value={Math.round(entity.transform.rotation[axis] * RAD2DEG)}
                    onChange={(e) => updateRotDeg(axis, parseFloat(e.target.value))}
                    className="w-full bg-transparent text-[11px] font-mono-tabular text-neutral-100 focus:outline-none"
                  />
                </label>
              ))}
            </div>
          </div>

          {/* Scale */}
          <div className="space-y-1">
            <div className="text-[11px] text-neutral-400">Scale</div>
            <div className="grid grid-cols-3 gap-1.5">
              {(['x', 'y', 'z'] as const).map((axis) => (
                <label key={axis} className="flex items-center bg-[#0d0f13] border border-white/[0.08] rounded px-1.5 py-1 gap-1">
                  <span className="text-[10px] font-mono-tabular text-neutral-500 uppercase">
                    {axis}
                  </span>
                  <input
                    type="number"
                    step={0.1}
                    min={0.1}
                    value={Number(entity.transform.scale[axis].toFixed(2))}
                    onChange={(e) => updateScale(axis, parseFloat(e.target.value))}
                    className="w-full bg-transparent text-[11px] font-mono-tabular text-neutral-100 focus:outline-none"
                  />
                </label>
              ))}
            </div>
          </div>
        </div>

        <div className="h-px bg-white/[0.08]" />

        {/* Material Override */}
        <div className="space-y-2">
          <h3 className="text-xs font-semibold text-neutral-200">Surface Material</h3>
          <div className="grid grid-cols-2 gap-2">
            <label className="flex items-center justify-between bg-[#0d0f13] border border-white/[0.08] rounded px-2 py-1 text-[11px] text-neutral-300">
              <span>Primary</span>
              <input
                type="color"
                value={entity.materialOverride?.primaryColor ?? '#b8b2a8'}
                onChange={(e) =>
                  onUpdateEntity(entity.id, {
                    materialOverride: {
                      ...entity.materialOverride,
                      primaryColor: e.target.value,
                    },
                  })
                }
                className="w-5 h-5 bg-transparent border-0 cursor-pointer"
              />
            </label>
            <label className="flex items-center justify-between bg-[#0d0f13] border border-white/[0.08] rounded px-2 py-1 text-[11px] text-neutral-300">
              <span>Accent</span>
              <input
                type="color"
                value={entity.materialOverride?.accentColor ?? '#374151'}
                onChange={(e) =>
                  onUpdateEntity(entity.id, {
                    materialOverride: {
                      ...entity.materialOverride,
                      accentColor: e.target.value,
                    },
                  })
                }
                className="w-5 h-5 bg-transparent border-0 cursor-pointer"
              />
            </label>
          </div>
        </div>

        {/* Extension-Specific Inspector Schema */}
        {asset?.inspectorSchema && asset.inspectorSchema.length > 0 && (
          <>
            <div className="h-px bg-white/[0.08]" />
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-neutral-200">
                Extension Parameters
              </h3>
              {asset.inspectorSchema.map((ctrl) => {
                const currentVal = entity.properties[ctrl.key];
                return (
                  <div key={ctrl.key} className="flex items-center justify-between gap-2 text-xs">
                    <label
                      htmlFor={`ext-prop-${ctrl.key}`}
                      className="text-[11px] text-neutral-300"
                    >
                      {ctrl.label}
                    </label>
                    {ctrl.type === 'color' ? (
                      <input
                        id={`ext-prop-${ctrl.key}`}
                        type="color"
                        value={String(currentVal ?? '#ffffff')}
                        onChange={(e) =>
                          onUpdateEntity(entity.id, {
                            properties: { ...entity.properties, [ctrl.key]: e.target.value },
                          })
                        }
                        className="w-7 h-6 bg-transparent border-0 cursor-pointer"
                      />
                    ) : (
                      <input
                        id={`ext-prop-${ctrl.key}`}
                        type="number"
                        min={ctrl.min}
                        max={ctrl.max}
                        step={ctrl.step ?? 1}
                        value={Number(currentVal ?? 0)}
                        onChange={(e) =>
                          onUpdateEntity(entity.id, {
                            properties: {
                              ...entity.properties,
                              [ctrl.key]: parseFloat(e.target.value),
                            },
                          })
                        }
                        className="w-20 bg-[#0d0f13] border border-white/[0.08] rounded px-2 py-1 text-[11px] font-mono-tabular text-neutral-100"
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}

        {/* Genuine Local Lights */}
        {entity.localLights && entity.localLights.length > 0 && (
          <>
            <div className="h-px bg-white/[0.08]" />
            <div className="space-y-2.5">
              <h3 className="text-xs font-semibold text-neutral-200 flex items-center gap-1.5">
                <Lightbulb className="w-3.5 h-3.5 text-amber-400" />
                <span>Local Lights</span>
              </h3>
              {entity.localLights.map((light, idx) => (
                <div
                  key={light.id}
                  className="bg-[#0e1116] border border-white/[0.06] rounded p-2 space-y-2"
                >
                  <label className="flex items-center justify-between text-[11px] text-neutral-200">
                    <span>{light.id}</span>
                    <input
                      type="checkbox"
                      checked={light.enabled}
                      onChange={(e) => {
                        const nextLights = structuredClone(entity.localLights!);
                        nextLights[idx].enabled = e.target.checked;
                        onUpdateEntity(entity.id, { localLights: nextLights });
                      }}
                      className="accent-amber-400"
                    />
                  </label>
                  <div className="flex items-center justify-between gap-2 text-[11px] text-neutral-400">
                    <span>Intensity</span>
                    <input
                      type="range"
                      min={0}
                      max={15}
                      step={0.5}
                      value={light.intensity}
                      onChange={(e) => {
                        const nextLights = structuredClone(entity.localLights!);
                        nextLights[idx].intensity = Number(e.target.value);
                        onUpdateEntity(entity.id, { localLights: nextLights });
                      }}
                      className="w-28 accent-amber-400"
                    />
                  </div>
                </div>
              ))}
            </div>
          </>
        )}

        <div className="pt-2">
          <button
            type="button"
            onClick={onDeleteSelected}
            className="w-full py-1.5 px-3 rounded bg-red-950/60 hover:bg-red-900/70 border border-red-500/25 text-xs font-medium text-red-200 flex items-center justify-center gap-1.5"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Delete Object</span>
          </button>
        </div>
      </div>
    </aside>
  );
}
