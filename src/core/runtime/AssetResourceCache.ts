import * as THREE from 'three';
import type { WorldWorkspaceData } from '../types';

export interface DecodedBinaryPayload {
  bytes: Uint8Array;
  mimeType: string;
}

interface CachedAssetRecord {
  signature: string;
  url: string;
  isBlobUrl: boolean;
  byteLength: number;
}

const WORKER_SCRIPT = `
self.onmessage = function(e) {
  var id = e.data.id;
  var dataUrl = e.data.dataUrl;
  try {
    var commaIdx = dataUrl.indexOf(',');
    if (commaIdx === -1) throw new Error('Invalid data URL');
    var header = dataUrl.slice(0, commaIdx);
    var body = dataUrl.slice(commaIdx + 1);
    var mimeMatch = /^data:([^;]+);base64$/i.exec(header);
    var mimeType = mimeMatch ? mimeMatch[1] : 'application/octet-stream';
    var bin = atob(body);
    var len = bin.length;
    var bytes = new Uint8Array(len);
    for (var i = 0; i < len; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    self.postMessage({ id: id, ok: true, mimeType: mimeType, buffer: bytes.buffer }, [bytes.buffer]);
  } catch (err) {
    self.postMessage({ id: id, ok: false, error: String(err && err.message ? err.message : err) });
  }
};
`;

const WORKER_DECODE_THRESHOLD_CHARS = 32_768;

export function decodeBase64DataUrlSync(dataUrl: string): DecodedBinaryPayload | null {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return null;
  const header = dataUrl.slice(0, commaIdx);
  const body = dataUrl.slice(commaIdx + 1);
  const mimeMatch = /^data:([^;]+);base64$/i.exec(header);
  if (!mimeMatch) return null;

  try {
    if (typeof Buffer !== 'undefined') {
      const buf = Buffer.from(body, 'base64');
      return {
        bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
        mimeType: mimeMatch[1] || 'application/octet-stream',
      };
    }
    if (typeof atob !== 'function') return null;
    const binStr = atob(body);
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) {
      bytes[i] = binStr.charCodeAt(i);
    }
    return {
      bytes,
      mimeType: mimeMatch[1] || 'application/octet-stream',
    };
  } catch {
    return null;
  }
}

export function computeAssetSignature(
  path: string,
  content: string,
  updatedAt?: number,
  size?: number,
): string {
  const len = content.length;
  const head = content.slice(0, 64);
  const tail = len > 64 ? content.slice(-32) : '';
  return `${path}|${updatedAt ?? 0}|${size ?? len}|${len}|${head}|${tail}`;
}

/**
 * Off-main-thread Web Worker decoder & persistent Blob URL cache for workspace assets.
 *
 * - Large binary assets (GLB/GLTF/textures) are decoded off the main thread in a Web Worker.
 * - Unchanged assets are reused instantaneously across Run / Reload / Stop cycles without
 *   redundant base64 decoding, Blob allocation, or texture/model re-uploads.
 * - Automatically revokes stale Blob URLs when assets change, are deleted, or are disposed.
 */
export class AssetResourceCache {
  private cache = new Map<string, CachedAssetRecord>();
  private worker: Worker | null = null;
  private workerUrl: string | null = null;
  private workerDisabled = false;
  private nextJobId = 1;
  private pendingJobs = new Map<
    number,
    {
      resolve: (res: DecodedBinaryPayload | null) => void;
    }
  >();

  private lastPrepDurationMs = 0;
  private lastCacheHits = 0;
  private lastCacheMisses = 0;

  getStats(): {
    cachedAssets: number;
    lastPrepDurationMs: number;
    lastCacheHits: number;
    lastCacheMisses: number;
    workerAvailable: boolean;
  } {
    return {
      cachedAssets: this.cache.size,
      lastPrepDurationMs: this.lastPrepDurationMs,
      lastCacheHits: this.lastCacheHits,
      lastCacheMisses: this.lastCacheMisses,
      workerAvailable: !this.workerDisabled && typeof Worker !== 'undefined',
    };
  }

  private ensureWorker(): Worker | null {
    if (this.workerDisabled || typeof Worker === 'undefined' || typeof Blob === 'undefined') {
      return null;
    }
    if (this.worker) return this.worker;
    try {
      const blob = new Blob([WORKER_SCRIPT], { type: 'application/javascript' });
      const url = URL.createObjectURL(blob);
      const worker = new Worker(url);
      worker.onmessage = (ev: MessageEvent) => {
        const msg = ev.data as {
          id: number;
          ok: boolean;
          mimeType?: string;
          buffer?: ArrayBuffer;
        };
        const job = this.pendingJobs.get(msg.id);
        if (!job) return;
        this.pendingJobs.delete(msg.id);
        if (msg.ok && msg.buffer) {
          job.resolve({
            bytes: new Uint8Array(msg.buffer),
            mimeType: msg.mimeType || 'application/octet-stream',
          });
        } else {
          job.resolve(null);
        }
      };
      worker.onerror = () => {
        this.workerDisabled = true;
        for (const [id, job] of this.pendingJobs.entries()) {
          this.pendingJobs.delete(id);
          job.resolve(null);
        }
      };
      this.workerUrl = url;
      this.worker = worker;
      return worker;
    } catch {
      this.workerDisabled = true;
      return null;
    }
  }

  private decodeInWorker(dataUrl: string): Promise<DecodedBinaryPayload | null> {
    const worker = this.ensureWorker();
    if (!worker) return Promise.resolve(decodeBase64DataUrlSync(dataUrl));

    return new Promise((resolve) => {
      const id = this.nextJobId++;
      this.pendingJobs.set(id, { resolve });
      try {
        worker.postMessage({ id, dataUrl });
      } catch {
        this.pendingJobs.delete(id);
        resolve(decodeBase64DataUrlSync(dataUrl));
      }
    });
  }

  async prepareWorkspaceAssets(
    workspace: WorldWorkspaceData,
    onProgress?: (loaded: number, total: number, currentPath: string) => void,
  ): Promise<{
    filesMap: Record<string, string>;
    assetUrlMap: Record<string, string>;
    prepDurationMs: number;
    cacheHits: number;
    cacheMisses: number;
  }> {
    const startMs = performance.now();
    const filesMap: Record<string, string> = {};
    const assetUrlMap: Record<string, string> = {};
    const activePaths = new Set<string>();

    let hits = 0;
    let misses = 0;
    const binaryEntries = Object.values(workspace.entries).filter(
      (entry) => entry.type === 'file' && entry.encoding === 'dataUrl' && Boolean(entry.content),
    );
    const totalBinary = binaryEntries.length;
    let completedBinary = 0;
    const decodeTasks: Array<Promise<void>> = [];

    for (const entry of Object.values(workspace.entries)) {
      if (entry.type !== 'file') continue;

      if (entry.encoding === 'dataUrl' && entry.content) {
        activePaths.add(entry.path);
        const sig = computeAssetSignature(
          entry.path,
          entry.content,
          entry.updatedAt,
          entry.size,
        );
        const existing = this.cache.get(entry.path);
        if (existing && existing.signature === sig) {
          hits++;
          completedBinary++;
          assetUrlMap[entry.path] = existing.url;
          filesMap[entry.path] = existing.url;
          onProgress?.(completedBinary, totalBinary, entry.path);
          continue;
        }

        if (existing && existing.isBlobUrl) {
          this.revokeUrl(existing.url);
          this.cache.delete(entry.path);
        }

        misses++;
        const dataUrl = entry.content;
        const entryPath = entry.path;
        const task = (async () => {
          let payload: DecodedBinaryPayload | null = null;
          if (dataUrl.length >= WORKER_DECODE_THRESHOLD_CHARS) {
            payload = await this.decodeInWorker(dataUrl);
          } else {
            payload = decodeBase64DataUrlSync(dataUrl);
          }

          let finalUrl = dataUrl;
          let isBlobUrl = false;
          let byteLength = dataUrl.length;

          if (payload && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
            let blobPart: ArrayBuffer;
            if (
              payload.bytes.byteOffset === 0 &&
              payload.bytes.byteLength === payload.bytes.buffer.byteLength &&
              payload.bytes.buffer instanceof ArrayBuffer
            ) {
              blobPart = payload.bytes.buffer;
            } else {
              const copy = new Uint8Array(payload.bytes.byteLength);
              copy.set(payload.bytes);
              blobPart = copy.buffer;
            }
            const blob = new Blob([blobPart], { type: payload.mimeType });
            finalUrl = URL.createObjectURL(blob);
            isBlobUrl = true;
            byteLength = payload.bytes.byteLength;
          }

          this.cache.set(entryPath, {
            signature: sig,
            url: finalUrl,
            isBlobUrl,
            byteLength,
          });
          assetUrlMap[entryPath] = finalUrl;
          filesMap[entryPath] = finalUrl;
          completedBinary++;
          onProgress?.(completedBinary, totalBinary, entryPath);
        })();
        decodeTasks.push(task);
      } else {
        filesMap[entry.path] = entry.content ?? '';
      }
    }

    if (decodeTasks.length > 0) {
      await Promise.all(decodeTasks);
    }

    // Evict and revoke Blob URLs for deleted workspace assets
    for (const [path, rec] of this.cache.entries()) {
      if (!activePaths.has(path)) {
        if (rec.isBlobUrl) this.revokeUrl(rec.url);
        this.cache.delete(path);
      }
    }

    const prepDurationMs = Math.round((performance.now() - startMs) * 100) / 100;
    this.lastPrepDurationMs = prepDurationMs;
    this.lastCacheHits = hits;
    this.lastCacheMisses = misses;

    return {
      filesMap,
      assetUrlMap,
      prepDurationMs,
      cacheHits: hits,
      cacheMisses: misses,
    };
  }

  clearAll(): void {
    for (const rec of this.cache.values()) {
      if (rec.isBlobUrl) this.revokeUrl(rec.url);
    }
    this.cache.clear();
  }

  dispose(): void {
    this.clearAll();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    if (this.workerUrl) {
      this.revokeUrl(this.workerUrl);
      this.workerUrl = null;
    }
    for (const [id, job] of this.pendingJobs.entries()) {
      this.pendingJobs.delete(id);
      job.resolve(null);
    }
  }

  private revokeUrl(url: string): void {
    THREE.Cache?.remove?.(url);
    if (typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return;
    try {
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
  }
}
