export type InitTaskPriority = 'high' | 'normal' | 'low';

interface ScheduledTask {
  id: number;
  generation: number;
  priority: InitTaskPriority;
  label: string;
  run: () => boolean | void; // Return true if task needs another slice to finish
  resolve: () => void;
  reject: (err: unknown) => void;
}

const PRIORITY_WEIGHT: Record<InitTaskPriority, number> = {
  high: 0,
  normal: 1,
  low: 2,
};

function yieldToMainThread(preferRaf = false): Promise<void> {
  return new Promise((resolve) => {
    if (
      preferRaf &&
      typeof requestAnimationFrame === 'function' &&
      (typeof document === 'undefined' || !document.hidden)
    ) {
      requestAnimationFrame(() => resolve());
      return;
    }
    if (typeof MessageChannel !== 'undefined') {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        channel.port2.close();
        resolve();
      };
      channel.port2.postMessage(null);
      return;
    }
    setTimeout(resolve, 0);
  });
}

/**
 * Adaptive, time-sliced initialization scheduler.
 *
 * - Lightweight workloads execute immediately on the fast path with zero scheduling overhead.
 * - Heavy multi-batch workloads execute in frame-budgeted slices, yielding between batches
 *   so the UI, touch controls, and animations stay responsive.
 * - Supports priority ordering and generation-based cancellation across Run/Stop/Reload cycles.
 */
export class InitializationScheduler {
  private queue: ScheduledTask[] = [];
  private nextTaskId = 1;
  private generation = 1;
  private pumping = false;
  private disposed = false;

  private readonly sliceBudgetMs: number;
  private readonly preferRafYield: boolean;

  constructor(options: { sliceBudgetMs?: number; preferRafYield?: boolean } = {}) {
    this.sliceBudgetMs = Math.max(2, options.sliceBudgetMs ?? 6);
    this.preferRafYield = options.preferRafYield ?? false;
  }

  getGeneration(): number {
    return this.generation;
  }

  getPendingCount(): number {
    return this.queue.length;
  }

  getSliceBudgetMs(): number {
    return this.sliceBudgetMs;
  }

  /**
   * Cancels all pending queued tasks (resolving their promises harmlessly)
   * and advances the generation token so in-flight callers know to abort.
   */
  cancelPending(): number {
    this.generation++;
    const dropped = this.queue.splice(0, this.queue.length);
    for (const task of dropped) {
      task.resolve();
    }
    return this.generation;
  }

  /**
   * Enqueues a task (or multi-step stepper returning `true` while work remains).
   * If `options.fastPath` is true and the queue is empty, runs immediately with zero delay.
   */
  schedule(
    fn: () => boolean | void,
    options: {
      priority?: InitTaskPriority;
      label?: string;
      generation?: number;
      fastPath?: boolean;
    } = {},
  ): Promise<void> {
    if (this.disposed) return Promise.resolve();
    const expectedGen = options.generation ?? this.generation;
    if (expectedGen !== this.generation) return Promise.resolve();

    if (options.fastPath && !this.pumping && this.queue.length === 0) {
      try {
        const more = fn();
        if (!more) return Promise.resolve();
      } catch (err) {
        return Promise.reject(err);
      }
    }

    return new Promise<void>((resolve, reject) => {
      this.queue.push({
        id: this.nextTaskId++,
        generation: expectedGen,
        priority: options.priority ?? 'normal',
        label: options.label ?? 'init-task',
        run: fn,
        resolve,
        reject,
      });

      this.queue.sort((a, b) => {
        const pDiff = PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority];
        return pDiff !== 0 ? pDiff : a.id - b.id;
      });

      if (!this.pumping) {
        void this.pump();
      }
    });
  }

  /**
   * Processes an array of items in adaptive time-sliced batches, yielding cleanly between slices.
   * Small arrays (`<= fastThreshold`) complete synchronously with zero scheduler overhead.
   */
  async processInBatches<T>(
    items: readonly T[],
    processor: (item: T, index: number) => void,
    options: {
      fastThreshold?: number;
      minBatchSize?: number;
      priority?: InitTaskPriority;
      label?: string;
      generation?: number;
    } = {},
  ): Promise<boolean> {
    const expectedGen = options.generation ?? this.generation;
    const fastThreshold = options.fastThreshold ?? 48;
    const minBatch = options.minBatchSize ?? 8;

    if (items.length === 0) return expectedGen === this.generation && !this.disposed;

    if (items.length <= fastThreshold && !this.pumping && this.queue.length === 0) {
      for (let i = 0; i < items.length; i++) {
        if (this.disposed || expectedGen !== this.generation) return false;
        processor(items[i], i);
      }
      return true;
    }

    let idx = 0;
    await this.schedule(
      () => {
        if (this.disposed || expectedGen !== this.generation) return false;
        const sliceStart = performance.now();
        let processed = 0;
        while (idx < items.length) {
          processor(items[idx], idx);
          idx++;
          processed++;
          if (
            processed >= minBatch &&
            idx < items.length &&
            performance.now() - sliceStart >= this.sliceBudgetMs
          ) {
            return true; // Yield and resume on next slice
          }
        }
        return false;
      },
      {
        priority: options.priority ?? 'normal',
        label: options.label ?? 'batch-process',
        generation: expectedGen,
      },
    );

    return !this.disposed && expectedGen === this.generation;
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;

    try {
      while (!this.disposed && this.queue.length > 0) {
        await yieldToMainThread(this.preferRafYield);
        if (this.disposed) break;

        const sliceStart = performance.now();
        while (!this.disposed && this.queue.length > 0) {
          const task = this.queue[0];
          if (task.generation !== this.generation) {
            this.queue.shift();
            task.resolve();
            continue;
          }

          let hasMore = false;
          try {
            hasMore = task.run() === true;
          } catch (err) {
            this.queue.shift();
            task.reject(err);
            continue;
          }

          if (!hasMore) {
            this.queue.shift();
            task.resolve();
          }

          if (performance.now() - sliceStart >= this.sliceBudgetMs) {
            break;
          }
        }
      }
    } finally {
      this.pumping = false;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.cancelPending();
  }
}
