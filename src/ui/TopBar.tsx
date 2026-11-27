import {
  Box,
  Camera,
  Download,
  FolderOpen,
  Grid3x3,
  Layers,
  Magnet,
  Maximize2,
  Move,
  PanelBottom,
  PanelLeft,
  PanelRight,
  Redo2,
  RotateCw,
  Save,
  Undo2,
} from 'lucide-react';
import type { GizmoMode, StudioEngineSettings } from '../core/engine/StudioEngine';

interface TopBarProps {
  projectName: string;
  onRenameProject: (name: string) => void;
  saveStatus: 'saved' | 'dirty' | 'saving';
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  gizmoMode: GizmoMode;
  onChangeGizmoMode: (mode: GizmoMode) => void;
  settings: StudioEngineSettings;
  onUpdateSettings: (patch: Partial<StudioEngineSettings>) => void;
  projectionMode: 'perspective' | 'orthographic';
  onToggleProjection: () => void;
  leftOpen: boolean;
  rightOpen: boolean;
  timelineOpen: boolean;
  onToggleLeft: () => void;
  onToggleRight: () => void;
  onToggleTimeline: () => void;
  aspectOverlay: 'none' | '9:16' | '16:9' | '1:1';
  onChangeAspectOverlay: (mode: 'none' | '9:16' | '16:9' | '1:1') => void;
  onSaveNow: () => void;
  onOpenProjectModal: () => void;
  onOpenExportModal: () => void;
}

export function TopBar(props: TopBarProps) {
  const {
    projectName,
    onRenameProject,
    saveStatus,
    canUndo,
    canRedo,
    onUndo,
    onRedo,
    gizmoMode,
    onChangeGizmoMode,
    settings,
    onUpdateSettings,
    projectionMode,
    onToggleProjection,
    leftOpen,
    rightOpen,
    timelineOpen,
    onToggleLeft,
    onToggleRight,
    onToggleTimeline,
    aspectOverlay,
    onChangeAspectOverlay,
    onSaveNow,
    onOpenProjectModal,
    onOpenExportModal,
  } = props;

  return (
    <header className="h-11 shrink-0 bg-[#12151b] border-b border-white/[0.08] px-2.5 flex items-center justify-between gap-2 select-none overflow-x-auto">
      {/* Zone 1: Brand + Project Identity */}
      <div className="flex items-center gap-2 shrink-0">
        <span className="text-sm font-bold tracking-[0.14em] text-white whitespace-nowrap shrink-0">
          NOVERA
        </span>
        <span className="h-4 w-px bg-white/10" aria-hidden="true" />
        <label htmlFor="project-title-input" className="sr-only">
          Project Name
        </label>
        <input
          id="project-title-input"
          type="text"
          value={projectName}
          onChange={(e) => onRenameProject(e.target.value)}
          className="bg-transparent text-xs font-medium text-neutral-200 hover:bg-white/5 focus:bg-[#1a1f28] focus:outline-none focus:ring-1 focus:ring-blue-500/60 rounded px-1.5 py-1 w-28 truncate"
          title="Rename project"
        />
        <span className="text-[11px] text-neutral-400 whitespace-nowrap shrink-0">
          {saveStatus === 'saving'
            ? 'Saving...'
            : saveStatus === 'dirty'
              ? 'Unsaved'
              : 'Saved'}
        </span>
      </div>

      {/* Zone 2: Studio Viewport Tools */}
      <div className="flex items-center gap-1 shrink-0">
        <div className="flex items-center bg-[#0d0f13] rounded-md p-0.5 border border-white/[0.06]">
          <button
            type="button"
            onClick={onUndo}
            disabled={!canUndo}
            aria-label="Undo"
            title="Undo (Ctrl+Z)"
            className="p-1.5 rounded text-neutral-300 hover:text-white hover:bg-white/10 disabled:opacity-30 disabled:pointer-events-none"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onRedo}
            disabled={!canRedo}
            aria-label="Redo"
            title="Redo (Ctrl+Y)"
            className="p-1.5 rounded text-neutral-300 hover:text-white hover:bg-white/10 disabled:opacity-30 disabled:pointer-events-none"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex items-center bg-[#0d0f13] rounded-md p-0.5 border border-white/[0.06]">
          <button
            type="button"
            onClick={() => onChangeGizmoMode('translate')}
            aria-label="Move tool"
            title="Move (G)"
            className={`px-2 py-1 rounded text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 ${
              gizmoMode === 'translate'
                ? 'bg-blue-600 text-white'
                : 'text-neutral-300 hover:text-white hover:bg-white/10'
            }`}
          >
            <Move className="w-3.5 h-3.5" />
            <span className="hidden 2xl:inline">Move</span>
          </button>
          <button
            type="button"
            onClick={() => onChangeGizmoMode('rotate')}
            aria-label="Rotate tool"
            title="Rotate (R)"
            className={`px-2 py-1 rounded text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 ${
              gizmoMode === 'rotate'
                ? 'bg-blue-600 text-white'
                : 'text-neutral-300 hover:text-white hover:bg-white/10'
            }`}
          >
            <RotateCw className="w-3.5 h-3.5" />
            <span className="hidden 2xl:inline">Rotate</span>
          </button>
          <button
            type="button"
            onClick={() => onChangeGizmoMode('scale')}
            aria-label="Scale tool"
            title="Scale (S)"
            className={`px-2 py-1 rounded text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 ${
              gizmoMode === 'scale'
                ? 'bg-blue-600 text-white'
                : 'text-neutral-300 hover:text-white hover:bg-white/10'
            }`}
          >
            <Maximize2 className="w-3.5 h-3.5" />
            <span className="hidden 2xl:inline">Scale</span>
          </button>
        </div>

        <div className="flex items-center bg-[#0d0f13] rounded-md p-0.5 border border-white/[0.06]">
          <button
            type="button"
            onClick={() => onUpdateSettings({ snapEnabled: !settings.snapEnabled })}
            aria-label="Toggle grid snap"
            aria-pressed={settings.snapEnabled}
            title="Grid Snap"
            className={`px-1.5 py-1 rounded text-xs flex items-center gap-1 whitespace-nowrap shrink-0 ${
              settings.snapEnabled
                ? 'bg-white/12 text-white'
                : 'text-neutral-400 hover:text-white'
            }`}
          >
            <Magnet className="w-3.5 h-3.5" />
            <span className="hidden 2xl:inline">Snap</span>
          </button>
          <button
            type="button"
            onClick={() => onUpdateSettings({ gridVisible: !settings.gridVisible })}
            aria-label="Toggle reference grid"
            aria-pressed={settings.gridVisible}
            title="Toggle Reference Grid"
            className={`px-1.5 py-1 rounded text-xs flex items-center gap-1 whitespace-nowrap shrink-0 ${
              settings.gridVisible
                ? 'bg-white/12 text-white'
                : 'text-neutral-400 hover:text-white'
            }`}
          >
            <Grid3x3 className="w-3.5 h-3.5" />
            <span className="hidden 2xl:inline">Grid</span>
          </button>
          <button
            type="button"
            onClick={() =>
              onUpdateSettings({ voidPlaneHelperEnabled: !settings.voidPlaneHelperEnabled })
            }
            aria-label="Toggle Void Plane helper"
            aria-pressed={settings.voidPlaneHelperEnabled}
            title="Toggle Y=0 Void Placement Plane Aid"
            className={`px-1.5 py-1 rounded text-xs flex items-center gap-1 whitespace-nowrap shrink-0 ${
              settings.voidPlaneHelperEnabled
                ? 'bg-amber-500/20 text-amber-300'
                : 'text-neutral-400 hover:text-white'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span className="hidden 2xl:inline">Void Plane</span>
          </button>
          <button
            type="button"
            onClick={onToggleProjection}
            aria-label="Toggle camera projection"
            title="Switch Perspective / Orthographic"
            className="px-1.5 py-1 rounded text-xs text-neutral-300 hover:text-white hover:bg-white/10 flex items-center gap-1 whitespace-nowrap shrink-0"
          >
            <Box className="w-3.5 h-3.5" />
            <span>{projectionMode === 'perspective' ? 'Persp' : 'Ortho'}</span>
          </button>
        </div>

        {/* Reels / Framing Safe Zone */}
        <div className="flex items-center bg-[#0d0f13] rounded-md p-0.5 border border-white/[0.06]">
          <Camera className="w-3.5 h-3.5 text-neutral-400 mx-1.5 shrink-0" aria-hidden="true" />
          <label htmlFor="frame-guide-select" className="sr-only">
            Aspect frame guide
          </label>
          <select
            id="frame-guide-select"
            value={aspectOverlay}
            onChange={(e) =>
              onChangeAspectOverlay(e.target.value as 'none' | '9:16' | '16:9' | '1:1')
            }
            className="bg-transparent text-xs text-neutral-200 pr-2 py-1 focus:outline-none cursor-pointer"
          >
            <option value="none" className="bg-[#15181e]">
              Full Frame
            </option>
            <option value="9:16" className="bg-[#15181e]">
              9:16 Reels
            </option>
            <option value="16:9" className="bg-[#15181e]">
              16:9 Wide
            </option>
            <option value="1:1" className="bg-[#15181e]">
              1:1 Square
            </option>
          </select>
        </div>
      </div>

      {/* Zone 3: Panels + Project + Primary Export CTA */}
      <div className="flex items-center gap-1.5 shrink-0">
        <div className="flex items-center bg-[#0d0f13] rounded-md p-0.5 border border-white/[0.06]">
          <button
            type="button"
            onClick={onToggleLeft}
            aria-label="Toggle left studio panel"
            aria-pressed={leftOpen}
            title="Toggle Assets & Extensions Panel"
            className={`p-1.5 rounded ${
              leftOpen ? 'bg-white/12 text-white' : 'text-neutral-400 hover:text-white'
            }`}
          >
            <PanelLeft className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onToggleTimeline}
            aria-label="Toggle bottom timeline"
            aria-pressed={timelineOpen}
            title="Toggle Timeline"
            className={`p-1.5 rounded ${
              timelineOpen ? 'bg-white/12 text-white' : 'text-neutral-400 hover:text-white'
            }`}
          >
            <PanelBottom className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onToggleRight}
            aria-label="Toggle right inspector"
            aria-pressed={rightOpen}
            title="Toggle Inspector"
            className={`p-1.5 rounded ${
              rightOpen ? 'bg-white/12 text-white' : 'text-neutral-400 hover:text-white'
            }`}
          >
            <PanelRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <button
          type="button"
          onClick={onSaveNow}
          aria-label="Save project"
          className="px-2.5 py-1.5 rounded-md text-xs font-medium bg-[#1a1f28] hover:bg-[#232936] text-neutral-200 border border-white/[0.08] flex items-center gap-1.5 whitespace-nowrap shrink-0"
        >
          <Save className="w-3.5 h-3.5" />
          <span>Save</span>
        </button>

        <button
          type="button"
          onClick={onOpenProjectModal}
          aria-label="Manage projects and backups"
          className="px-2.5 py-1.5 rounded-md text-xs font-medium bg-[#1a1f28] hover:bg-[#232936] text-neutral-200 border border-white/[0.08] flex items-center gap-1.5 whitespace-nowrap shrink-0"
        >
          <FolderOpen className="w-3.5 h-3.5" />
          <span>Projects</span>
        </button>

        <button
          type="button"
          onClick={onOpenExportModal}
          className="px-3 py-1.5 rounded-md text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white flex items-center gap-1.5 whitespace-nowrap shrink-0"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Render &amp; Export</span>
        </button>
      </div>
    </header>
  );
}
