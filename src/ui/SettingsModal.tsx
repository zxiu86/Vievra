import { Grid3x3, Trash2, X } from 'lucide-react';
import type { AppSettings } from '../core/types';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onClearWorld: () => void;
}

export function SettingsModal({
  open,
  onClose,
  settings,
  onUpdateSettings,
  onClearWorld,
}: SettingsModalProps) {
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-3 sm:p-4"
    >
      <div className="w-full max-w-sm bg-[#131720] border border-white/10 rounded-lg shadow-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between">
          <h2 id="settings-modal-title" className="text-sm font-semibold text-white">
            Settings
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="min-h-[44px] min-w-[44px] sm:min-h-[32px] sm:min-w-[32px] rounded text-neutral-400 hover:text-white hover:bg-white/10 flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs font-medium text-white flex items-center gap-1.5">
                <Grid3x3 className="w-3.5 h-3.5 text-neutral-400" />
                <span>Spatial Reference Grid</span>
              </div>
              <p className="text-[11px] text-neutral-400 mt-0.5">
                Optional host guide overlay (off by default).
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.showReferenceGrid}
              onClick={() => onUpdateSettings({ showReferenceGrid: !settings.showReferenceGrid })}
              className={`min-h-[40px] sm:min-h-[32px] px-3 rounded-md text-xs font-semibold shrink-0 ${
                settings.showReferenceGrid
                  ? 'bg-blue-600 text-white'
                  : 'bg-[#1c212d] text-neutral-300 border border-white/10'
              }`}
            >
              {settings.showReferenceGrid ? 'On' : 'Off'}
            </button>
          </div>

          <div className="pt-3 border-t border-white/[0.08] flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs font-medium text-white">Clear World Scene</div>
              <p className="text-[11px] text-neutral-400 mt-0.5">
                Removes rendered scene objects without deleting extensions.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                onClearWorld();
                onClose();
              }}
              className="min-h-[40px] sm:min-h-[32px] px-3 rounded-md bg-red-950/60 hover:bg-red-900/70 border border-red-500/35 text-xs font-medium text-red-200 flex items-center gap-1.5 shrink-0"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
