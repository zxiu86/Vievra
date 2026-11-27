import { Blocks, FolderOpen, Grid3x3, RotateCcw } from 'lucide-react';
import type { StudioEngineSettings } from '../core/engine/StudioEngine';

interface TopBarProps {
  projectName: string;
  saveStatus: 'saved' | 'dirty' | 'saving';
  settings: StudioEngineSettings;
  onToggleGrid: () => void;
  onResetCamera: () => void;
  extensionsOpen: boolean;
  onToggleExtensions: () => void;
  activeExtensionCount: number;
  onOpenProjectModal: () => void;
}

export function TopBar(props: TopBarProps) {
  const {
    projectName,
    saveStatus,
    settings,
    onToggleGrid,
    onResetCamera,
    extensionsOpen,
    onToggleExtensions,
    activeExtensionCount,
    onOpenProjectModal,
  } = props;

  return (
    <header className="h-12 shrink-0 bg-[#12151b] border-b border-white/[0.08] px-2 sm:px-3 flex items-center justify-between gap-1.5 sm:gap-2 select-none">
      {/* Brand + Project Modal Trigger */}
      <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-1">
        <span className="text-xs sm:text-sm font-bold tracking-[0.1em] sm:tracking-[0.14em] text-white whitespace-nowrap shrink-0">
          NOVERA
        </span>
        <span className="h-4 w-px bg-white/10 shrink-0" aria-hidden="true" />
        <button
          type="button"
          onClick={onOpenProjectModal}
          aria-label="Open projects and persistence"
          className="min-h-[40px] sm:min-h-[34px] px-1.5 sm:px-2 rounded-md text-xs font-medium text-neutral-200 hover:text-white hover:bg-white/[0.06] flex items-center gap-1.5 min-w-0 max-w-[140px] sm:max-w-[220px]"
          title="Projects & Save"
        >
          <FolderOpen className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
          <span className="truncate">{projectName}</span>
          <span
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              saveStatus === 'dirty'
                ? 'bg-amber-400'
                : saveStatus === 'saving'
                  ? 'bg-blue-400'
                  : 'bg-emerald-400'
            }`}
            title={
              saveStatus === 'dirty'
                ? 'Saving pending'
                : saveStatus === 'saving'
                  ? 'Saving...'
                  : 'Saved locally'
            }
          />
        </button>
      </div>

      {/* Viewport Utilities + Primary Extensions Toggle */}
      <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
        <button
          type="button"
          onClick={onToggleGrid}
          aria-label="Toggle spatial grid"
          aria-pressed={settings.gridVisible}
          title="Toggle Reference Grid"
          className={`min-h-[40px] min-w-[40px] sm:min-h-[34px] sm:min-w-[34px] sm:px-2.5 rounded-md text-xs font-medium flex items-center justify-center gap-1.5 border ${
            settings.gridVisible
              ? 'bg-white/[0.08] text-white border-white/15'
              : 'bg-[#171b23] text-neutral-400 border-white/[0.06] hover:text-white'
          }`}
        >
          <Grid3x3 className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
          <span className="hidden sm:inline">Grid</span>
        </button>

        <button
          type="button"
          onClick={onResetCamera}
          aria-label="Reset camera view"
          title="Reset Camera View"
          className="min-h-[40px] min-w-[40px] sm:min-h-[34px] sm:min-w-[34px] sm:px-2.5 rounded-md text-xs font-medium bg-[#171b23] text-neutral-300 hover:text-white hover:bg-white/[0.08] border border-white/[0.06] flex items-center justify-center gap-1.5"
        >
          <RotateCcw className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
          <span className="hidden md:inline">Reset View</span>
        </button>

        <button
          type="button"
          onClick={onToggleExtensions}
          aria-label="Toggle Extensions sidebar"
          aria-expanded={extensionsOpen}
          data-testid="toggle-extensions-btn"
          className={`min-h-[40px] sm:min-h-[34px] px-2.5 sm:px-3 rounded-md text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap transition-colors ${
            extensionsOpen
              ? 'bg-blue-600 text-white hover:bg-blue-500'
              : 'bg-[#1b2230] text-neutral-100 hover:bg-[#242d40] border border-white/12'
          }`}
        >
          <Blocks className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
          <span>Extensions</span>
          {activeExtensionCount > 0 && (
            <span className="font-mono-tabular text-[11px] bg-black/25 px-1.5 py-0.5 rounded">
              {activeExtensionCount}
            </span>
          )}
        </button>
      </div>
    </header>
  );
}
