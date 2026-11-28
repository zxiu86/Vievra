export type BottleneckKind =
  | 'idle'
  | 'balanced'
  | 'cpu-bound'
  | 'gpu-bound'
  | 'memory-pressure'
  | 'spike';

export interface PerformanceDiagnostics {
  fps: number;
  frameTimeMs: number;
  p95FrameTimeMs: number;
  cpuWorkMs: number;
  renderSubmitMs: number;
  frameTimeJitterMs: number;
  spikeCount: number;
  drawCalls: number;
  triangles: number;
  lines: number;
  points: number;
  geometries: number;
  textures: number;
  programs: number;
  pixelRatio: number;
  bottleneck: BottleneckKind;
  isSoftwareGl: boolean;
  isMobile: boolean;
  instancedProxies: number;
  batchedProxies: number;
  batchedSourceMeshes: number;
  culledGroups: number;
  shadowMapSkipped: boolean;
  activeObjects: number;
  worldInitMs: number;
  assetPrepMs: number;
  gpuMemoryEstimateBytes: number;
  schedulerPendingTasks: number;
}

export interface AdaptiveResolutionConfig {
  minPixelRatio: number;
  maxPixelRatio: number;
  targetFrameMs: number;
  downgradeThresholdMs: number;
  upgradeThresholdMs: number;
  downgradeFramesRequired: number;
  upgradeFramesRequired: number;
  cooldownFrames: number;
}

const DEFAULT_LEVELS = [2.0, 1.75, 1.5, 1.25, 1.0, 0.85, 0.75];

export class AdaptiveResolutionController {
  private levels: number[];
  private currentIndex: number;
  private slowStreak = 0;
  private fastStreak = 0;
  private cooldownRemaining = 0;
  private config: AdaptiveResolutionConfig;

  private rebuildLevels(minDpr: number, maxDpr: number): void {
    const filtered = DEFAULT_LEVELS.filter((v) => v >= minDpr - 1e-4 && v <= maxDpr + 1e-4);
    if (!filtered.some((v) => Math.abs(v - maxDpr) < 0.02)) {
      filtered.unshift(Math.round(maxDpr * 100) / 100);
    }
    if (!filtered.some((v) => Math.abs(v - minDpr) < 0.02)) {
      filtered.push(Math.round(minDpr * 100) / 100);
    }
    this.levels = Array.from(new Set(filtered)).sort((a, b) => b - a);
  }

  constructor(initialPixelRatio: number, config: Partial<AdaptiveResolutionConfig> = {}) {
    const minDpr = config.minPixelRatio ?? 0.75;
    const maxDpr = Math.max(minDpr, config.maxPixelRatio ?? initialPixelRatio);
    this.config = {
      minPixelRatio: minDpr,
      maxPixelRatio: maxDpr,
      targetFrameMs: config.targetFrameMs ?? 16.7,
      downgradeThresholdMs: config.downgradeThresholdMs ?? 24.0,
      upgradeThresholdMs: config.upgradeThresholdMs ?? 13.5,
      downgradeFramesRequired: config.downgradeFramesRequired ?? 18,
      upgradeFramesRequired: config.upgradeFramesRequired ?? 75,
      cooldownFrames: config.cooldownFrames ?? 45,
    };

    this.levels = [];
    this.rebuildLevels(minDpr, maxDpr);
    this.currentIndex = 0;
  }

  setMaxPixelRatio(nextMaxPixelRatio: number): number | null {
    const clampedMax = Math.max(this.config.minPixelRatio, nextMaxPixelRatio);
    if (Math.abs(clampedMax - this.config.maxPixelRatio) < 0.01) {
      return null;
    }
    const prevDpr = this.getPixelRatio();
    this.config.maxPixelRatio = clampedMax;
    this.rebuildLevels(this.config.minPixelRatio, clampedMax);
    const target = Math.min(prevDpr, clampedMax);
    let bestIdx = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < this.levels.length; i++) {
      const diff = Math.abs(this.levels[i] - target);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    this.currentIndex = bestIdx;
    this.slowStreak = 0;
    this.fastStreak = 0;
    const updated = this.getPixelRatio();
    return Math.abs(updated - prevDpr) >= 0.01 ? updated : null;
  }

  getPixelRatio(): number {
    return this.levels[this.currentIndex] ?? this.config.maxPixelRatio;
  }

  getLevels(): readonly number[] {
    return this.levels;
  }

  /**
   * Feed a real measured frame interval (ms). Returns the new pixel ratio if
   * a sustained change occurred, otherwise null.
   */
  recordFrame(frameMs: number): number | null {
    if (!Number.isFinite(frameMs) || frameMs <= 0) return null;

    // Ignore extreme tab-switch / background pauses (> 250ms) so a single pause
    // does not unfairly downgrade resolution.
    if (frameMs > 250) {
      this.slowStreak = 0;
      this.fastStreak = 0;
      return null;
    }

    if (this.cooldownRemaining > 0) {
      this.cooldownRemaining--;
      return null;
    }

    if (frameMs >= this.config.downgradeThresholdMs) {
      this.slowStreak++;
      this.fastStreak = 0;
      if (
        this.slowStreak >= this.config.downgradeFramesRequired &&
        this.currentIndex < this.levels.length - 1
      ) {
        this.currentIndex++;
        this.slowStreak = 0;
        this.cooldownRemaining = this.config.cooldownFrames;
        return this.getPixelRatio();
      }
    } else if (frameMs <= this.config.upgradeThresholdMs) {
      this.fastStreak++;
      this.slowStreak = Math.max(0, this.slowStreak - 1);
      if (this.fastStreak >= this.config.upgradeFramesRequired && this.currentIndex > 0) {
        this.currentIndex--;
        this.fastStreak = 0;
        this.cooldownRemaining = this.config.cooldownFrames;
        return this.getPixelRatio();
      }
    } else {
      this.slowStreak = Math.max(0, this.slowStreak - 1);
      this.fastStreak = Math.max(0, this.fastStreak - 1);
    }

    return null;
  }

  reset(): void {
    this.currentIndex = 0;
    this.slowStreak = 0;
    this.fastStreak = 0;
    this.cooldownRemaining = 0;
  }
}

const WINDOW_SIZE = 60;

export class PerformanceMonitor {
  private frameIntervals = new Float64Array(WINDOW_SIZE);
  private sortedScratch = new Float64Array(WINDOW_SIZE);
  private writeIndex = 0;
  private sampleCount = 0;

  private emaFrameMs = 0;
  private emaCpuMs = 0;
  private emaRenderMs = 0;
  private spikeCount = 0;
  private lastRenderStartMs = 0;

  private drawCalls = 0;
  private triangles = 0;
  private lines = 0;
  private points = 0;
  private geometries = 0;
  private textures = 0;
  private programs = 0;

  private instancedProxies = 0;
  private batchedProxies = 0;
  private batchedSourceMeshes = 0;
  private culledGroups = 0;
  private shadowMapSkipped = false;
  private activeObjects = 0;
  private worldInitMs = 0;
  private assetPrepMs = 0;
  private gpuMemoryEstimateBytes = 0;
  private schedulerPendingTasks = 0;

  readonly isSoftwareGl: boolean;
  readonly isMobile: boolean;
  private pixelRatio: number;

  constructor(isSoftwareGl: boolean, isMobile: boolean, initialPixelRatio: number) {
    this.isSoftwareGl = isSoftwareGl;
    this.isMobile = isMobile;
    this.pixelRatio = initialPixelRatio;
  }

  setPixelRatio(dpr: number): void {
    this.pixelRatio = dpr;
  }

  setStartupMetrics(metrics: {
    worldInitMs?: number;
    assetPrepMs?: number;
    activeObjects?: number;
    gpuMemoryEstimateBytes?: number;
    schedulerPendingTasks?: number;
  }): void {
    if (metrics.worldInitMs !== undefined) this.worldInitMs = metrics.worldInitMs;
    if (metrics.assetPrepMs !== undefined) this.assetPrepMs = metrics.assetPrepMs;
    if (metrics.activeObjects !== undefined) this.activeObjects = metrics.activeObjects;
    if (metrics.gpuMemoryEstimateBytes !== undefined) {
      this.gpuMemoryEstimateBytes = metrics.gpuMemoryEstimateBytes;
    }
    if (metrics.schedulerPendingTasks !== undefined) {
      this.schedulerPendingTasks = metrics.schedulerPendingTasks;
    }
  }

  resetFrameClock(): void {
    this.lastRenderStartMs = 0;
  }

  recordFrame(params: {
    nowMs: number;
    cpuWorkMs: number;
    renderSubmitMs: number;
    drawCalls: number;
    triangles: number;
    lines: number;
    points: number;
    geometries: number;
    textures: number;
    programs: number;
    instancedProxies: number;
    batchedProxies: number;
    batchedSourceMeshes: number;
    culledGroups: number;
    shadowMapSkipped: boolean;
    continuous: boolean;
    activeObjects?: number;
    gpuMemoryEstimateBytes?: number;
    schedulerPendingTasks?: number;
  }): number | null {
    let intervalMs: number | null = null;
    if (this.lastRenderStartMs > 0) {
      const delta = params.nowMs - this.lastRenderStartMs;
      const maxActiveDeltaMs = this.isSoftwareGl ? 3000 : 1000;
      // Ignore extreme background/pause gaps, measure all real active frame intervals
      if (delta > 0 && delta <= maxActiveDeltaMs && params.continuous) {
        intervalMs = delta;
        this.frameIntervals[this.writeIndex] = delta;
        this.writeIndex = (this.writeIndex + 1) % WINDOW_SIZE;
        if (this.sampleCount < WINDOW_SIZE) this.sampleCount++;
        this.emaFrameMs = this.emaFrameMs === 0 ? delta : this.emaFrameMs * 0.88 + delta * 0.12;
        if (delta > 50) {
          this.spikeCount++;
        }
      }
    }
    this.lastRenderStartMs = params.nowMs;

    this.emaCpuMs = this.emaCpuMs === 0 ? params.cpuWorkMs : this.emaCpuMs * 0.85 + params.cpuWorkMs * 0.15;
    this.emaRenderMs =
      this.emaRenderMs === 0
        ? params.renderSubmitMs
        : this.emaRenderMs * 0.85 + params.renderSubmitMs * 0.15;

    this.drawCalls = params.drawCalls;
    this.triangles = params.triangles;
    this.lines = params.lines;
    this.points = params.points;
    this.geometries = params.geometries;
    this.textures = params.textures;
    this.programs = params.programs;
    this.instancedProxies = params.instancedProxies;
    this.batchedProxies = params.batchedProxies;
    this.batchedSourceMeshes = params.batchedSourceMeshes;
    this.culledGroups = params.culledGroups;
    this.shadowMapSkipped = params.shadowMapSkipped;
    if (params.activeObjects !== undefined) this.activeObjects = params.activeObjects;
    if (params.gpuMemoryEstimateBytes !== undefined) {
      this.gpuMemoryEstimateBytes = params.gpuMemoryEstimateBytes;
    }
    if (params.schedulerPendingTasks !== undefined) {
      this.schedulerPendingTasks = params.schedulerPendingTasks;
    }

    return intervalMs;
  }

  getDiagnostics(): PerformanceDiagnostics {
    let p95 = this.emaFrameMs;
    let jitter = 0;

    if (this.sampleCount > 2) {
      let sum = 0;
      for (let i = 0; i < this.sampleCount; i++) {
        const v = this.frameIntervals[i];
        this.sortedScratch[i] = v;
        sum += v;
      }
      const mean = sum / this.sampleCount;
      let sq = 0;
      for (let i = 0; i < this.sampleCount; i++) {
        const d = this.frameIntervals[i] - mean;
        sq += d * d;
      }
      jitter = Math.sqrt(sq / this.sampleCount);

      const slice = this.sortedScratch.subarray(0, this.sampleCount);
      slice.sort();
      const idx = Math.min(this.sampleCount - 1, Math.floor(this.sampleCount * 0.95));
      p95 = slice[idx];
    }

    const bottleneck = this.classifyBottleneck(p95);
    const fps = this.emaFrameMs > 0 ? Math.min(240, 1000 / this.emaFrameMs) : 0;

    return {
      fps: Math.round(fps * 10) / 10,
      frameTimeMs: Math.round(this.emaFrameMs * 100) / 100,
      p95FrameTimeMs: Math.round(p95 * 100) / 100,
      cpuWorkMs: Math.round(this.emaCpuMs * 100) / 100,
      renderSubmitMs: Math.round(this.emaRenderMs * 100) / 100,
      frameTimeJitterMs: Math.round(jitter * 100) / 100,
      spikeCount: this.spikeCount,
      drawCalls: this.drawCalls,
      triangles: this.triangles,
      lines: this.lines,
      points: this.points,
      geometries: this.geometries,
      textures: this.textures,
      programs: this.programs,
      pixelRatio: this.pixelRatio,
      bottleneck,
      isSoftwareGl: this.isSoftwareGl,
      isMobile: this.isMobile,
      instancedProxies: this.instancedProxies,
      batchedProxies: this.batchedProxies,
      batchedSourceMeshes: this.batchedSourceMeshes,
      culledGroups: this.culledGroups,
      shadowMapSkipped: this.shadowMapSkipped,
      activeObjects: this.activeObjects,
      worldInitMs: this.worldInitMs,
      assetPrepMs: this.assetPrepMs,
      gpuMemoryEstimateBytes: this.gpuMemoryEstimateBytes,
      schedulerPendingTasks: this.schedulerPendingTasks,
    };
  }

  private classifyBottleneck(p95FrameMs: number): BottleneckKind {
    if (this.sampleCount === 0 && this.emaCpuMs === 0) return 'idle';
    if (this.textures > 128 || this.geometries > 1000) return 'memory-pressure';
    if (this.emaCpuMs > 12 || this.drawCalls > 600) return 'cpu-bound';
    if (p95FrameMs > 50 && this.emaFrameMs < 24) return 'spike';
    if (this.emaFrameMs > 22 || this.emaRenderMs > 12) return 'gpu-bound';
    return 'balanced';
  }
}
