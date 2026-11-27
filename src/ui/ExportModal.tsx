import { Download, Film, X } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import type { StudioEngine } from '../core/engine/StudioEngine';
import {
  RenderExporter,
  detectExportCapabilities,
  type ExportProgress,
  type ExportResult,
} from '../core/export/RenderExporter';
import type { DirectorCamera, RenderExportConfig } from '../core/types';

interface ExportModalProps {
  open: boolean;
  onClose: () => void;
  engine: StudioEngine | null;
  directorCameras: DirectorCamera[];
  defaultDuration: number;
}

const ASPECT_PRESETS: Record<
  RenderExportConfig['aspectPreset'],
  { label: string; width: number; height: number }
> = {
  '9:16': { label: '9:16 Reels / Vertical (540×960)', width: 540, height: 960 },
  '16:9': { label: '16:9 Widescreen (1280×720)', width: 1280, height: 720 },
  '1:1': { label: '1:1 Square Feed (720×720)', width: 720, height: 720 },
};

export function ExportModal(props: ExportModalProps) {
  const { open, onClose, engine, directorCameras, defaultDuration } = props;
  const exporterRef = useRef(new RenderExporter());
  const capabilities = useMemo(() => detectExportCapabilities(), []);

  const [aspectPreset, setAspectPreset] = useState<RenderExportConfig['aspectPreset']>('9:16');
  const [cameraId, setCameraId] = useState<string>('viewport');
  const [format, setFormat] = useState<RenderExportConfig['format']>('png-sequence');
  const [fps, setFps] = useState<number>(30);
  const [duration, setDuration] = useState<number>(Math.min(defaultDuration, 4));
  const [shadows, setShadows] = useState<boolean>(true);

  const [isRendering, setIsRendering] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [result, setResult] = useState<ExportResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const presetDims = ASPECT_PRESETS[aspectPreset];

  const handleStartExport = async () => {
    if (!engine) return;
    setIsRendering(true);
    setError(null);
    setResult(null);
    setProgress({ currentFrame: 0, totalFrames: 1, percent: 0, status: 'Initializing render...' });

    const cam =
      cameraId === 'viewport'
        ? null
        : directorCameras.find((c) => c.id === cameraId) ?? null;

    try {
      const res = await exporterRef.current.runExport(
        engine,
        {
          cameraId,
          aspectPreset,
          width: presetDims.width,
          height: presetDims.height,
          fps,
          duration,
          format,
          shadows,
        },
        cam,
        (p) => setProgress(p),
        (url) => setPreviewUrl(url),
      );
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsRendering(false);
    }
  };

  const handleDownloadResult = () => {
    if (!result) return;
    const url = URL.createObjectURL(result.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = result.filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-modal-title"
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
    >
      <div className="w-full max-w-2xl bg-[#14171f] border border-white/10 rounded-lg shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Film className="w-4 h-4 text-blue-400" />
            <h2 id="export-modal-title" className="text-sm font-semibold text-white">
              Deterministic Render &amp; Content Export
            </h2>
          </div>
          <button
            type="button"
            onClick={() => {
              if (isRendering) exporterRef.current.cancel();
              onClose();
            }}
            aria-label="Close export dialog"
            className="p-1 rounded text-neutral-400 hover:text-white hover:bg-white/10"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 overflow-y-auto grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Render Configuration */}
          <div className="space-y-3">
            <div className="space-y-1">
              <label htmlFor="export-aspect" className="block text-xs font-medium text-neutral-300">
                Format Aspect Ratio
              </label>
              <select
                id="export-aspect"
                value={aspectPreset}
                disabled={isRendering}
                onChange={(e) =>
                  setAspectPreset(e.target.value as RenderExportConfig['aspectPreset'])
                }
                className="w-full bg-[#0d0f13] border border-white/10 rounded px-2.5 py-1.5 text-xs text-neutral-100"
              >
                {Object.entries(ASPECT_PRESETS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="export-camera" className="block text-xs font-medium text-neutral-300">
                Camera Source
              </label>
              <select
                id="export-camera"
                value={cameraId}
                disabled={isRendering}
                onChange={(e) => setCameraId(e.target.value)}
                className="w-full bg-[#0d0f13] border border-white/10 rounded px-2.5 py-1.5 text-xs text-neutral-100"
              >
                <option value="viewport">Active Viewport Camera</option>
                {directorCameras.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} (FOV {c.fov}°)
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="export-format" className="block text-xs font-medium text-neutral-300">
                Output Container
              </label>
              <select
                id="export-format"
                value={format}
                disabled={isRendering}
                onChange={(e) => setFormat(e.target.value as RenderExportConfig['format'])}
                className="w-full bg-[#0d0f13] border border-white/10 rounded px-2.5 py-1.5 text-xs text-neutral-100"
              >
                <option value="png-sequence">PNG Frame Sequence (.tar archive)</option>
                <option value="png-still">High-Res Still Frame (.png)</option>
                {capabilities.mediaRecorderWebM && (
                  <option value="webm">WebM Video (Canvas Stream)</option>
                )}
              </select>
            </div>

            {format !== 'png-still' && (
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1 text-xs text-neutral-300">
                  <span>Frame Rate (FPS)</span>
                  <select
                    value={fps}
                    disabled={isRendering}
                    onChange={(e) => setFps(Number(e.target.value))}
                    className="w-full bg-[#0d0f13] border border-white/10 rounded px-2 py-1.5 text-xs font-mono-tabular text-neutral-100"
                  >
                    <option value={24}>24 fps</option>
                    <option value={30}>30 fps</option>
                    <option value={60}>60 fps</option>
                  </select>
                </label>

                <label className="space-y-1 text-xs text-neutral-300">
                  <span>Duration (s)</span>
                  <input
                    type="number"
                    min={0.5}
                    max={60}
                    step={0.5}
                    disabled={isRendering}
                    value={duration}
                    onChange={(e) => setDuration(Math.max(0.5, Number(e.target.value) || 2))}
                    className="w-full bg-[#0d0f13] border border-white/10 rounded px-2 py-1.5 text-xs font-mono-tabular text-neutral-100"
                  />
                </label>
              </div>
            )}

            <label className="flex items-center justify-between text-xs text-neutral-300 pt-1">
              <span>Render Dynamic Shadows (GPU)</span>
              <input
                type="checkbox"
                checked={shadows}
                disabled={isRendering}
                onChange={(e) => setShadows(e.target.checked)}
                className="accent-blue-500"
              />
            </label>

            <div className="bg-[#0e1116] border border-white/[0.06] rounded p-2.5 space-y-1 text-[11px] text-neutral-400">
              {capabilities.notes.map((n, i) => (
                <div key={i}>{n}</div>
              ))}
            </div>
          </div>

          {/* Preview & Real Progress */}
          <div className="flex flex-col justify-between space-y-3">
            <div className="bg-[#0a0c10] border border-white/[0.08] rounded-md h-56 flex items-center justify-center overflow-hidden">
              {previewUrl ? (
                <img
                  src={previewUrl}
                  alt="Render output preview"
                  className="max-h-full max-w-full object-contain"
                />
              ) : (
                <span className="text-xs text-neutral-500 px-4 text-center">
                  Rendered frame preview appears here during export.
                </span>
              )}
            </div>

            {progress && (
              <div className="space-y-1.5">
                <div className="flex justify-between text-[11px] font-mono-tabular text-neutral-300">
                  <span>{progress.status}</span>
                  <span>{progress.percent}%</span>
                </div>
                <div className="w-full h-2 bg-[#0d0f13] rounded overflow-hidden">
                  <div
                    className="h-full bg-blue-500 transition-all"
                    style={{ width: `${progress.percent}%` }}
                  />
                </div>
              </div>
            )}

            {error && <p className="text-xs text-red-400">{error}</p>}

            {result && (
              <div className="bg-emerald-950/40 border border-emerald-500/30 rounded p-2.5 flex items-center justify-between gap-2">
                <div className="text-[11px] text-emerald-200 min-w-0">
                  <div className="font-semibold truncate">{result.filename}</div>
                  <div className="font-mono-tabular text-emerald-300/80">
                    {result.frameCount} frame(s) · {(result.blob.size / 1024).toFixed(1)} KB
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleDownloadResult}
                  className="px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white flex items-center gap-1 shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download</span>
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="px-4 py-3 border-t border-white/[0.08] flex items-center justify-end gap-2 bg-[#10131a]">
          {isRendering ? (
            <button
              type="button"
              onClick={() => exporterRef.current.cancel()}
              className="px-3 py-1.5 rounded bg-red-700 hover:bg-red-600 text-xs font-medium text-white"
            >
              Cancel Render
            </button>
          ) : (
            <button
              type="button"
              onClick={handleStartExport}
              className="px-4 py-1.5 rounded bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white"
            >
              Start Render
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
