import type { StudioEngine } from '../engine/StudioEngine';
import type { DirectorCamera, RenderExportConfig } from '../types';

export interface ExportProgress {
  currentFrame: number;
  totalFrames: number;
  percent: number;
  status: string;
}

export interface ExportResult {
  blob: Blob;
  filename: string;
  mimeType: string;
  frameCount: number;
  encoderUsed: string;
}

export interface ExportCapabilities {
  webCodecsVideoEncoder: boolean;
  mediaRecorderWebM: boolean;
  pngSequenceTar: boolean;
  notes: string[];
}

export function detectExportCapabilities(): ExportCapabilities {
  const hasWebCodecs = typeof window !== 'undefined' && 'VideoEncoder' in window;
  const hasMediaRecorder =
    typeof window !== 'undefined' &&
    'MediaRecorder' in window &&
    typeof HTMLCanvasElement !== 'undefined' &&
    'captureStream' in HTMLCanvasElement.prototype;

  const notes: string[] = [
    'PNG Sequence (.tar) renders every frame deterministically at exact target resolution.',
  ];
  if (hasMediaRecorder) {
    notes.push('WebM video captures deterministic stepped frames via Canvas stream.');
  } else {
    notes.push('MediaRecorder WebM unavailable in this browser; use PNG Sequence.');
  }
  if (hasWebCodecs) {
    notes.push('WebCodecs VideoEncoder API detected in browser.');
  }

  return {
    webCodecsVideoEncoder: hasWebCodecs,
    mediaRecorderWebM: hasMediaRecorder,
    pngSequenceTar: true,
    notes,
  };
}

/**
 * Minimal, dependency-free POSIX TAR builder for packaging deterministic
 * PNG frame sequences into a single downloadable archive.
 */
function buildTarArchive(files: Array<{ name: string; data: Uint8Array }>): Blob {
  const blocks: Uint8Array[] = [];
  const encoder = new TextEncoder();

  for (const file of files) {
    const header = new Uint8Array(512);
    const nameBytes = encoder.encode(file.name.slice(0, 99));
    header.set(nameBytes, 0);

    const writeOctal = (val: number, offset: number, length: number) => {
      const str = val.toString(8).padStart(length - 1, '0') + '\0';
      header.set(encoder.encode(str), offset);
    };

    writeOctal(0o644, 100, 8);
    writeOctal(0, 108, 8);
    writeOctal(0, 116, 8);
    writeOctal(file.data.byteLength, 124, 12);
    writeOctal(Math.floor(Date.now() / 1000), 136, 12);
    // Checksum placeholder spaces
    header.set(encoder.encode('        '), 148);
    header[156] = 48; // '0' regular file

    let checksum = 0;
    for (let i = 0; i < 512; i++) checksum += header[i];
    const chkStr = checksum.toString(8).padStart(6, '0') + '\0 ';
    header.set(encoder.encode(chkStr), 148);

    blocks.push(header);
    blocks.push(file.data);

    const remainder = file.data.byteLength % 512;
    if (remainder !== 0) {
      blocks.push(new Uint8Array(512 - remainder));
    }
  }

  // Two 512-byte zero blocks terminate a TAR archive
  blocks.push(new Uint8Array(1024));
  return new Blob(blocks as BlobPart[], { type: 'application/x-tar' });
}

function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(async (blob) => {
      if (!blob) {
        reject(new Error('Failed to encode PNG frame from canvas.'));
        return;
      }
      const buf = await blob.arrayBuffer();
      resolve(new Uint8Array(buf));
    }, 'image/png');
  });
}

export class RenderExporter {
  private cancelled = false;

  cancel(): void {
    this.cancelled = true;
  }

  async runExport(
    engine: StudioEngine,
    config: RenderExportConfig,
    camera: DirectorCamera | null,
    onProgress: (p: ExportProgress) => void,
    onPreviewFrame?: (dataUrl: string) => void,
  ): Promise<ExportResult> {
    this.cancelled = false;

    if (config.format === 'png-still') {
      onProgress({ currentFrame: 1, totalFrames: 1, percent: 50, status: 'Rendering frame...' });
      const canvas = await engine.renderDeterministicFrame({
        time: 0,
        width: config.width,
        height: config.height,
        camera,
        shadows: config.shadows,
      });
      const pngBytes = await canvasToPngBytes(canvas);
      onPreviewFrame?.(canvas.toDataURL('image/png'));
      onProgress({ currentFrame: 1, totalFrames: 1, percent: 100, status: 'Completed' });
      return {
        blob: new Blob([pngBytes.buffer as ArrayBuffer], { type: 'image/png' }),
        filename: `novera_frame_${config.width}x${config.height}.png`,
        mimeType: 'image/png',
        frameCount: 1,
        encoderUsed: 'Canvas PNG',
      };
    }

    const totalFrames = Math.max(1, Math.round(config.duration * config.fps));

    if (config.format === 'png-sequence') {
      const files: Array<{ name: string; data: Uint8Array }> = [];
      for (let i = 0; i < totalFrames; i++) {
        if (this.cancelled) throw new Error('Export cancelled by user.');
        const time = i / config.fps;
        onProgress({
          currentFrame: i + 1,
          totalFrames,
          percent: Math.round(((i + 1) / totalFrames) * 100),
          status: `Rendering frame ${i + 1} / ${totalFrames}`,
        });
        const frameCanvas = await engine.renderDeterministicFrame({
          time,
          width: config.width,
          height: config.height,
          camera,
          shadows: config.shadows,
        });
        if (i === 0 || i % Math.max(1, Math.floor(totalFrames / 6)) === 0) {
          onPreviewFrame?.(frameCanvas.toDataURL('image/jpeg', 0.75));
        }
        const data = await canvasToPngBytes(frameCanvas);
        const name = `frame_${String(i + 1).padStart(5, '0')}.png`;
        files.push({ name, data });
        // Yield briefly to keep UI responsive
        await new Promise((r) => setTimeout(r, 0));
      }

      const tarBlob = buildTarArchive(files);
      return {
        blob: tarBlob,
        filename: `novera_${config.aspectPreset.replace(':', 'x')}_${config.fps}fps.tar`,
        mimeType: 'application/x-tar',
        frameCount: totalFrames,
        encoderUsed: 'Deterministic PNG Sequence (.tar)',
      };
    }

    // WebM video capture via stepped deterministic canvas stream
    if (typeof MediaRecorder === 'undefined') {
      throw new Error('MediaRecorder is not supported in this browser; please export as PNG Sequence.');
    }

    const stageCanvas = document.createElement('canvas');
    stageCanvas.width = config.width;
    stageCanvas.height = config.height;
    const stageCtx = stageCanvas.getContext('2d');
    if (!stageCtx) throw new Error('Could not acquire 2D staging canvas.');

    const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
      ? 'video/webm;codecs=vp9'
      : 'video/webm';

    const stream = stageCanvas.captureStream(config.fps);
    const recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: 6_000_000,
    });
    const chunks: BlobPart[] = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunks.push(ev.data);
    };

    const stoppedPromise = new Promise<Blob>((resolve) => {
      recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
    });

    recorder.start();

    const frameDelayMs = Math.max(16, Math.round(1000 / config.fps));
    for (let i = 0; i < totalFrames; i++) {
      if (this.cancelled) {
        recorder.stop();
        throw new Error('Export cancelled by user.');
      }
      const time = i / config.fps;
      onProgress({
        currentFrame: i + 1,
        totalFrames,
        percent: Math.round(((i + 1) / totalFrames) * 100),
        status: `Encoding frame ${i + 1} / ${totalFrames}`,
      });
      const frameCanvas = await engine.renderDeterministicFrame({
        time,
        width: config.width,
        height: config.height,
        camera,
        shadows: config.shadows,
      });
      stageCtx.clearRect(0, 0, config.width, config.height);
      stageCtx.drawImage(frameCanvas, 0, 0);
      if (i === 0 || i % Math.max(1, Math.floor(totalFrames / 6)) === 0) {
        onPreviewFrame?.(stageCanvas.toDataURL('image/jpeg', 0.75));
      }
      await new Promise((r) => setTimeout(r, frameDelayMs));
    }

    recorder.stop();
    const videoBlob = await stoppedPromise;
    return {
      blob: videoBlob,
      filename: `novera_${config.aspectPreset.replace(':', 'x')}_${config.fps}fps.webm`,
      mimeType,
      frameCount: totalFrames,
      encoderUsed: mimeType,
    };
  }
}
