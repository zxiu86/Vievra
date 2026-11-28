import { Blocks, FolderOpen, FolderTree, RotateCcw, Settings } from 'lucide-react';
import type { StudioMode } from './CodeEditStudio';

interface TopBarProps {
  projectName: string;
  saveStatus: 'saved' | 'dirty' | 'saving';
  onOpenProjects: () => void;
  onResetCamera: () => void;
  onOpenSettings: () => void;
  studioOpen: boolean;
  studioMode: StudioMode;
  onToggleWorld: () => void;
  worldRunning: boolean;
  onToggleExtensions: () => void;
  activeExtensionCount: number;
}

export function TopBar(props: TopBarProps) {
  const {
    projectName,
    saveStatus,
    onOpenProjects,
    onResetCamera,
    onOpenSettings,
    studioOpen,
    studioMode,
    onToggleWorld,
    worldRunning,
    onToggleExtensions,
    activeExtensionCount,
  } = props;

  const worldOpen = studioOpen && studioMode === 'world';
  const extensionsOpen = studioOpen && studioMode === 'extensions';

  return (
    <header
      data-testid="novera-topbar"
      className="h-12 shrink-0 bg-[#10131a] border-b border-white/[0.08] px-2 sm:px-3 flex items-center justify-between gap-1 sm:gap-2 select-none"
    >
      <div className="flex items-center gap-1 sm:gap-2 min-w-0 flex-1">
        <span className="text-xs sm:text-sm font-bold tracking-[0.06em] sm:tracking-[0.14em] text-white whitespace-nowrap shrink-0">
          NOVERA
        </span>
        <span className="h-4 w-px bg-white/10 shrink-0 hidden sm:block" aria-hidden="true" />
        <button
          type="button"
          onClick={onOpenProjects}
          aria-label="Open project manager"
          className="min-h-[38px] sm:min-h-[34px] px-2 rounded-sm text-xs font-medium text-neutral-200 hover:text-white hover:bg-white/[0.06] flex items-center gap-1.5 min-w-0 flex-1 sm:flex-initial max-w-[145px] sm:max-w-[210px]"
          title="Projects, Save, Import & Export"
        >
          <FolderOpen className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
          <span className="truncate">{projectName}</span>
          <span
            className={`w-1.5 h-1.5 rounded-sm shrink-0 ${
              saveStatus === 'dirty'
                ? 'bg-amber-400'
                : saveStatus === 'saving'
                  ? 'bg-sky-400'
                  : 'bg-emerald-400'
            }`}
            title={
              saveStatus === 'dirty'
                ? 'Unsaved changes'
                : saveStatus === 'saving'
                  ? 'Saving...'
                  : 'Saved'
            }
          />
        </button>
      </div>

      <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
        <button
          type="button"
          onClick={onResetCamera}
          aria-label="Reset camera view"
          title="Reset Camera View"
          className="min-h-[38px] min-w-[38px] sm:min-h-[34px] sm:min-w-[34px] sm:px-2.5 rounded-sm text-xs font-medium bg-[#161a23] text-neutral-300 hover:text-white hover:bg-white/[0.08] border border-white/[0.08] flex items-center justify-center gap-1.5"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span className="hidden md:inline">Reset View</span>
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          aria-label="Open settings"
          title="Settings"
          className="min-h-[38px] min-w-[38px] sm:min-h-[34px] sm:min-w-[34px] rounded-sm text-xs font-medium bg-[#161a23] text-neutral-300 hover:text-white hover:bg-white/[0.08] border border-white/[0.08] flex items-center justify-center"
        >
          <Settings className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={onToggleWorld}
          aria-label="Toggle World Code & Edit Studio"
          aria-expanded={worldOpen}
          data-testid="toggle-world-btn"
          className={`min-h-[38px] sm:min-h-[34px] px-2.5 sm:px-3 rounded-sm text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap transition-colors ${
            worldOpen
              ? 'bg-blue-600 text-white hover:bg-blue-500'
              : 'bg-[#1a202e] text-neutral-100 hover:bg-[#232b3d] border border-white/12'
          }`}
        >
          <FolderTree className="w-3.5 h-3.5 shrink-0" />
          <span>World</span>
          {worldRunning && (
            <span
              className="w-1.5 h-1.5 rounded-sm bg-emerald-400 shrink-0"
              title="World entry script running"
            />
          )}
        </button>

        <button
          type="button"
          onClick={onToggleExtensions}
          aria-label="Toggle Extensions Code & Edit Studio"
          aria-expanded={extensionsOpen}
          data-testid="toggle-extensions-btn"
          className={`min-h-[38px] sm:min-h-[34px] px-2.5 sm:px-3 rounded-sm text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap transition-colors ${
            extensionsOpen
              ? 'bg-blue-600 text-white hover:bg-blue-500'
              : 'bg-[#1a202e] text-neutral-100 hover:bg-[#232b3d] border border-white/12'
          }`}
        >
          <Blocks className="w-3.5 h-3.5 shrink-0" />
          <span className="sm:hidden">Ext</span>
          <span className="hidden sm:inline">Extensions</span>
          {activeExtensionCount > 0 && (
            <span className="font-mono-tabular text-[11px] bg-black/30 px-1.5 py-0.5 rounded-sm">
              {activeExtensionCount}
            </span>
          )}
        </button>
      </div>
    </header>
  );
}
