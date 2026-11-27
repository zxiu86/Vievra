import { Download, FilePlus2, History, Save, Trash2, Upload, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ProjectDocument } from '../core/types';
import type {
  ProjectBackupRecord,
  ProjectStorage,
  ProjectSummary,
} from '../persistence/ProjectStorage';

interface ProjectModalProps {
  open: boolean;
  onClose: () => void;
  storage: ProjectStorage;
  currentProject: ProjectDocument;
  onRenameProject: (name: string) => void;
  onSaveNow: () => Promise<void>;
  onCreateEmptyWorld: () => void;
  onLoadProjectDocument: (doc: ProjectDocument) => void;
  onExportJson: () => void;
}

export function ProjectModal(props: ProjectModalProps) {
  const {
    open,
    onClose,
    storage,
    currentProject,
    onRenameProject,
    onSaveNow,
    onCreateEmptyWorld,
    onLoadProjectDocument,
    onExportJson,
  } = props;

  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [backups, setBackups] = useState<ProjectBackupRecord[]>([]);
  const [importError, setImportError] = useState<string | null>(null);

  const refreshLists = async () => {
    const [p, b] = await Promise.all([storage.listProjects(), storage.listBackups()]);
    setProjects(p);
    setBackups(b);
  };

  useEffect(() => {
    if (open) {
      refreshLists();
    }
  }, [open]);

  if (!open) return null;

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportError(null);
    try {
      const text = await file.text();
      const doc = storage.parseFromJsonString(text);
      onLoadProjectDocument(doc);
      onClose();
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Invalid project file.');
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="project-modal-title"
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-3 sm:p-4"
    >
      <div className="w-full max-w-2xl bg-[#14171f] border border-white/10 rounded-lg shadow-2xl overflow-hidden flex flex-col max-h-[88dvh]">
        <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between">
          <h2 id="project-modal-title" className="text-sm font-semibold text-white">
            World Projects &amp; Persistence
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close projects dialog"
            className="min-h-[44px] min-w-[44px] sm:min-h-[32px] sm:min-w-[32px] rounded text-neutral-400 hover:text-white hover:bg-white/10 flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 overflow-y-auto space-y-5">
          {/* Current World Name */}
          <div className="space-y-1.5">
            <label htmlFor="modal-project-name" className="block text-xs font-medium text-neutral-300">
              Current World Name
            </label>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                id="modal-project-name"
                type="text"
                value={currentProject.name}
                onChange={(e) => onRenameProject(e.target.value)}
                className="flex-1 min-h-[44px] sm:min-h-[36px] bg-[#0b0d12] border border-white/12 rounded-md px-3 text-base sm:text-xs text-white focus:outline-none focus:border-blue-500"
              />
              <button
                type="button"
                onClick={async () => {
                  await onSaveNow();
                  refreshLists();
                }}
                className="min-h-[44px] sm:min-h-[36px] px-4 rounded-md bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white flex items-center justify-center gap-1.5 shrink-0"
              >
                <Save className="w-3.5 h-3.5" />
                <span>Save World</span>
              </button>
            </div>
          </div>

          {/* Quick Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                onCreateEmptyWorld();
                onClose();
              }}
              className="min-h-[44px] sm:min-h-[34px] px-3 rounded bg-[#1e2430] hover:bg-[#272f3f] text-xs font-medium text-neutral-100 border border-white/10 flex items-center gap-1.5"
            >
              <FilePlus2 className="w-3.5 h-3.5" />
              <span>New Empty World</span>
            </button>

            <button
              type="button"
              onClick={onExportJson}
              className="min-h-[44px] sm:min-h-[34px] px-3 rounded bg-[#1e2430] hover:bg-[#272f3f] text-xs font-medium text-neutral-100 border border-white/10 flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export .novera.json</span>
            </button>

            <label className="min-h-[44px] sm:min-h-[34px] px-3 rounded bg-[#1e2430] hover:bg-[#272f3f] text-xs font-medium text-neutral-100 border border-white/10 flex items-center gap-1.5 cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              <span>Import .novera.json</span>
              <input
                type="file"
                accept=".json,.novera.json"
                onChange={handleImportFile}
                className="sr-only"
              />
            </label>
          </div>

          {importError && <p className="text-xs text-red-400">{importError}</p>}

          {/* Saved Projects */}
          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-neutral-200">Saved Worlds</h3>
            {projects.length === 0 ? (
              <p className="text-xs text-neutral-500">
                No saved worlds in browser database yet. Extension source files are stored separately from worlds.
              </p>
            ) : (
              <div className="space-y-1.5">
                {projects.map((proj) => (
                  <div
                    key={proj.id}
                    className="flex items-center justify-between gap-3 bg-[#10131a] border border-white/[0.06] rounded px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-neutral-100 truncate">
                        {proj.name} {proj.id === currentProject.id ? '(Current)' : ''}
                      </div>
                      <div className="text-[11px] text-neutral-400 font-mono-tabular">
                        {proj.entityCount} objects · {new Date(proj.updatedAt).toLocaleString()}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={async () => {
                          const loaded = await storage.loadProject(proj.id);
                          if (loaded) {
                            onLoadProjectDocument(loaded);
                            onClose();
                          }
                        }}
                        className="min-h-[40px] sm:min-h-[30px] px-3 rounded bg-[#212735] hover:bg-blue-600 text-xs text-white"
                      >
                        Load
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await storage.deleteProject(proj.id);
                          refreshLists();
                        }}
                        aria-label={`Delete project ${proj.name}`}
                        className="min-h-[40px] min-w-[40px] sm:min-h-[30px] sm:min-w-[30px] rounded text-neutral-400 hover:text-red-400 flex items-center justify-center"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Recovery Backups */}
          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-neutral-200 flex items-center gap-1.5">
              <History className="w-3.5 h-3.5 text-neutral-400" />
              <span>Autosave &amp; Recovery Backups</span>
            </h3>
            {backups.length === 0 ? (
              <p className="text-xs text-neutral-500">
                Automatic recovery snapshots appear here when you save or switch worlds.
              </p>
            ) : (
              <div className="space-y-1.5">
                {backups.map((bkp) => (
                  <div
                    key={bkp.backupId}
                    className="flex items-center justify-between gap-3 bg-[#10131a] border border-white/[0.06] rounded px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-neutral-200 truncate">
                        {bkp.projectName} ({bkp.reason})
                      </div>
                      <div className="text-[11px] text-neutral-400 font-mono-tabular">
                        {bkp.document.entities.length} objects ·{' '}
                        {new Date(bkp.savedAt).toLocaleString()}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onLoadProjectDocument(bkp.document);
                        onClose();
                      }}
                      className="min-h-[40px] sm:min-h-[30px] px-3 rounded bg-[#212735] hover:bg-amber-600 text-xs text-white shrink-0"
                    >
                      Restore
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
