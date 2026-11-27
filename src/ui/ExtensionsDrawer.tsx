import {
  AlertCircle,
  Code2,
  FileUp,
  FolderUp,
  Maximize2,
  Minimize2,
  Play,
  Plus,
  Power,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type {
  AssetDefinition,
  ExtensionManifest,
  ExtensionToolDefinition,
} from '../extensions/ExtensionAPI';
import type { ExtensionRecord } from '../extensions/ExtensionRegistry';
import {
  createNewEditorTarget,
  ExtensionCodeEditor,
  type CodeEditorTarget,
} from './ExtensionCodeEditor';

interface ExtensionsDrawerProps {
  open: boolean;
  onClose: () => void;
  extensions: ExtensionRecord[];
  assets: AssetDefinition[];
  tools: ExtensionToolDefinition[];
  activePlacementAssetId: string | null;
  onToggleExtension: (id: string, enable: boolean) => Promise<void>;
  onReloadExtension: (id: string) => Promise<{ ok: boolean; error?: string }>;
  onRemoveExtension: (id: string) => Promise<void>;
  onSaveExtensionSource: (
    manifest: ExtensionManifest,
    code: string,
    isNew: boolean,
    runAfter: boolean,
  ) => Promise<{ ok: boolean; error?: string }>;
  onImportFiles: (files: FileList) => Promise<{ ok: boolean; error?: string }>;
  onRunTool: (tool: ExtensionToolDefinition) => Promise<void>;
  onSelectPlacementAsset: (asset: AssetDefinition | null) => void;
}

export function ExtensionsDrawer(props: ExtensionsDrawerProps) {
  const {
    open,
    onClose,
    extensions,
    assets,
    tools,
    activePlacementAssetId,
    onToggleExtension,
    onReloadExtension,
    onRemoveExtension,
    onSaveExtensionSource,
    onImportFiles,
    onRunTool,
    onSelectPlacementAsset,
  } = props;

  const [editorTarget, setEditorTarget] = useState<CodeEditorTarget | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [mobileExpanded, setMobileExpanded] = useState(false);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (folderInputRef.current) {
      folderInputRef.current.setAttribute('webkitdirectory', '');
      folderInputRef.current.setAttribute('directory', '');
    }
  }, [open, editorTarget]);

  if (!open) return null;

  const handleFileInput = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setImportError(null);
    const res = await onImportFiles(files);
    if (!res.ok) {
      setImportError(res.error ?? 'Failed to import extension.');
    }
    e.target.value = '';
  };

  const isExpanded = mobileExpanded || editorTarget !== null;

  return (
    <aside
      aria-label="Extensions Sidebar"
      data-testid="extensions-drawer"
      className={`fixed md:static inset-x-0 bottom-0 z-30 md:z-auto w-full md:w-[390px] lg:w-[420px] shrink-0 bg-[#12151b] border-t md:border-t-0 md:border-l border-white/[0.1] flex flex-col overflow-hidden transition-[height] duration-150 ${
        isExpanded ? 'h-[calc(100dvh-3rem)] md:h-full' : 'h-[62dvh] md:h-full'
      }`}
    >
      {/* Drawer Header */}
      <div className="h-12 px-3 border-b border-white/[0.08] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <h2 className="text-sm font-semibold text-white truncate">Extensions</h2>
          <span className="text-[11px] font-mono-tabular text-neutral-400">
            {extensions.filter((e) => e.status === 'active').length}/{extensions.length} active
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {!editorTarget && (
            <button
              type="button"
              onClick={() => setMobileExpanded((v) => !v)}
              aria-label={mobileExpanded ? 'Collapse extensions sheet' : 'Expand extensions sheet'}
              className="md:hidden min-h-[44px] min-w-[44px] rounded-md text-neutral-400 hover:text-white hover:bg-white/[0.06] flex items-center justify-center"
            >
              {mobileExpanded ? (
                <Minimize2 className="w-4 h-4" />
              ) : (
                <Maximize2 className="w-4 h-4" />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Extensions sidebar"
            className="min-h-[44px] min-w-[44px] md:min-h-[32px] md:min-w-[32px] rounded-md text-neutral-400 hover:text-white hover:bg-white/[0.06] flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {editorTarget ? (
        <ExtensionCodeEditor
          target={editorTarget}
          onCancel={() => setEditorTarget(null)}
          onSaveOnly={async (manifest, code, isNew) => {
            const res = await onSaveExtensionSource(manifest, code, isNew, false);
            if (res.ok) {
              setEditorTarget({
                mode: 'edit',
                manifest,
                code,
                isActive: false,
              });
            }
            return res;
          }}
          onSaveAndRun={async (manifest, code, isNew) => {
            const res = await onSaveExtensionSource(manifest, code, isNew, true);
            if (res.ok) {
              setEditorTarget(null);
            }
            return res;
          }}
        />
      ) : (
        <div className="flex-1 overflow-y-auto p-3 space-y-3">
          {/* Create & Import Actions */}
          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              data-testid="new-extension-btn"
              onClick={() => setEditorTarget(createNewEditorTarget())}
              className="min-h-[44px] md:min-h-[36px] px-2.5 rounded-md bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white flex items-center justify-center gap-1.5"
            >
              <Plus className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" />
              <span className="truncate">New</span>
            </button>

            <label className="min-h-[44px] md:min-h-[36px] px-2.5 rounded-md bg-[#1a202c] hover:bg-[#232b3b] border border-white/10 text-xs font-medium text-neutral-100 flex items-center justify-center gap-1.5 cursor-pointer">
              <FileUp className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" />
              <span className="truncate">Import File</span>
              <input
                type="file"
                accept=".js,.mjs,.json"
                multiple
                onChange={handleFileInput}
                className="sr-only"
              />
            </label>

            <label className="min-h-[44px] md:min-h-[36px] px-2.5 rounded-md bg-[#1a202c] hover:bg-[#232b3b] border border-white/10 text-xs font-medium text-neutral-100 flex items-center justify-center gap-1.5 cursor-pointer">
              <FolderUp className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" />
              <span className="truncate">Folder</span>
              <input
                ref={folderInputRef}
                type="file"
                multiple
                onChange={handleFileInput}
                className="sr-only"
              />
            </label>
          </div>

          {importError && (
            <div
              role="alert"
              className="bg-red-950/60 border border-red-500/40 rounded-md p-2.5 text-xs text-red-200 flex items-start justify-between gap-2"
            >
              <div className="flex items-start gap-2 min-w-0">
                <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                <span className="break-words">{importError}</span>
              </div>
              <button
                type="button"
                onClick={() => setImportError(null)}
                aria-label="Dismiss import error"
                className="text-red-300 hover:text-white shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Installed Extensions List */}
          <div className="space-y-2.5">
            {extensions.map((ext) => {
              const extTools = tools.filter((t) => t.extensionId === ext.manifest.id);
              const extAssets = assets.filter((a) => a.extensionId === ext.manifest.id);
              const isActive = ext.status === 'active';

              return (
                <div
                  key={ext.manifest.id}
                  data-extension-id={ext.manifest.id}
                  className="bg-[#171b24] border border-white/[0.08] rounded-lg p-3 space-y-2.5"
                >
                  {/* Header */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            ext.status === 'active'
                              ? 'bg-emerald-400'
                              : ext.status === 'error'
                                ? 'bg-red-400'
                                : 'bg-neutral-500'
                          }`}
                        />
                        <h3 className="text-xs font-semibold text-white truncate">
                          {ext.manifest.name}
                        </h3>
                        <span className="text-[11px] font-mono-tabular text-neutral-500 shrink-0">
                          v{ext.manifest.version}
                        </span>
                      </div>
                      <p className="text-[11px] font-mono-tabular text-neutral-500 truncate mt-0.5">
                        {ext.manifest.id}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => onToggleExtension(ext.manifest.id, !isActive)}
                      aria-pressed={isActive}
                      className={`min-h-[40px] md:min-h-[30px] px-2.5 rounded-md text-xs font-semibold flex items-center gap-1 shrink-0 ${
                        isActive
                          ? 'bg-emerald-600/20 text-emerald-300 border border-emerald-500/35 hover:bg-emerald-600/30'
                          : 'bg-[#222836] text-neutral-200 border border-white/10 hover:bg-blue-600 hover:text-white'
                      }`}
                    >
                      <Power className="w-3.5 h-3.5" />
                      <span>{isActive ? 'Active' : 'Activate'}</span>
                    </button>
                  </div>

                  {ext.manifest.description && (
                    <p className="text-xs text-neutral-400 leading-snug">
                      {ext.manifest.description}
                    </p>
                  )}

                  {ext.errorMessage && (
                    <div
                      role="alert"
                      className="bg-red-950/60 border border-red-500/35 rounded p-2 text-[11px] font-mono-tabular text-red-200 flex items-start gap-1.5"
                    >
                      <AlertCircle className="w-3.5 h-3.5 text-red-400 shrink-0 mt-0.5" />
                      <span className="break-words">{ext.errorMessage}</span>
                    </div>
                  )}

                  {/* Actions: Edit Code, Reload, Remove */}
                  <div className="flex items-center gap-1.5 pt-0.5">
                    <button
                      type="button"
                      onClick={() =>
                        setEditorTarget({
                          mode: 'edit',
                          manifest: ext.manifest,
                          code: ext.code,
                          isActive,
                          errorMessage: ext.errorMessage,
                        })
                      }
                      className="flex-1 min-h-[40px] md:min-h-[30px] px-2.5 rounded bg-[#11141c] hover:bg-[#1e2433] border border-white/[0.08] text-xs text-neutral-200 flex items-center justify-center gap-1.5"
                    >
                      <Code2 className="w-3.5 h-3.5 text-blue-400" />
                      <span>Edit Code</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => onReloadExtension(ext.manifest.id)}
                      title="Reload extension"
                      aria-label={`Reload ${ext.manifest.name}`}
                      className="min-h-[40px] min-w-[40px] md:min-h-[30px] md:min-w-[30px] px-2 rounded bg-[#11141c] hover:bg-[#1e2433] border border-white/[0.08] text-xs text-neutral-300 hover:text-white flex items-center justify-center"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                    </button>

                    {!ext.builtIn && (
                      <button
                        type="button"
                        onClick={() => onRemoveExtension(ext.manifest.id)}
                        title="Remove extension"
                        aria-label={`Remove ${ext.manifest.name}`}
                        className="min-h-[40px] min-w-[40px] md:min-h-[30px] md:min-w-[30px] px-2 rounded bg-[#11141c] hover:bg-red-950/60 border border-white/[0.08] text-xs text-neutral-400 hover:text-red-300 flex items-center justify-center"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  {/* Registered Extension Tools / Actions */}
                  {isActive && extTools.length > 0 && (
                    <div className="pt-2 border-t border-white/[0.06] space-y-1.5">
                      <div className="text-[11px] font-medium text-neutral-400">Actions</div>
                      <div className="flex flex-col gap-1.5">
                        {extTools.map((tool) => (
                          <button
                            key={tool.id}
                            type="button"
                            onClick={async () => {
                              await onRunTool(tool);
                              // On mobile, collapse drawer slightly or keep accessible; no obstruction
                            }}
                            className="w-full min-h-[42px] md:min-h-[32px] px-2.5 rounded bg-[#1f2634] hover:bg-blue-600/30 border border-white/[0.08] text-left text-xs text-neutral-100 flex items-center justify-between gap-2"
                          >
                            <span className="truncate">{tool.label}</span>
                            <Play className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Registered Placeable Assets */}
                  {isActive && extAssets.length > 0 && (
                    <div className="pt-2 border-t border-white/[0.06] space-y-1.5">
                      <div className="text-[11px] font-medium text-neutral-400">
                        Placeable 3D Objects
                      </div>
                      <div className="grid grid-cols-1 gap-1.5">
                        {extAssets.map((asset) => {
                          const placing = activePlacementAssetId === asset.id;
                          return (
                            <button
                              key={asset.id}
                              type="button"
                              onClick={() => {
                                onSelectPlacementAsset(placing ? null : asset);
                                // On mobile, close drawer automatically when starting placement so user can tap world!
                                if (!placing && window.innerWidth < 768) {
                                  onClose();
                                }
                              }}
                              className={`w-full min-h-[44px] md:min-h-[34px] px-2.5 rounded border text-left text-xs flex items-center justify-between gap-2 ${
                                placing
                                  ? 'bg-blue-600 border-blue-400 text-white font-semibold'
                                  : 'bg-[#121620] hover:bg-[#1d2433] border-white/[0.08] text-neutral-200'
                              }`}
                            >
                              <span className="flex items-center gap-2 min-w-0">
                                <span
                                  className="w-3 h-3 rounded-sm shrink-0 border border-white/20"
                                  style={{ backgroundColor: asset.iconColor }}
                                />
                                <span className="truncate">{asset.name}</span>
                              </span>
                              <span className="text-[11px] opacity-85 shrink-0">
                                {placing ? 'Placing...' : 'Place'}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </aside>
  );
}
