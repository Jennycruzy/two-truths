// A small worker pool: at most `concurrency` jobs run at once, and each worker waits
// `delayMs` after a job so a site is never hit in a burst.

export interface PoolOptions {
  concurrency: number;
  delayMs: number;
  sleep?: (ms: number) => Promise<void>;
  /** Checked before each job starts; returning true stops taking new jobs. */
  shouldStop?: () => boolean;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function runPool<T, R>(
  items: T[],
  job: (item: T, index: number) => Promise<R>,
  opts: PoolOptions,
): Promise<{ results: (R | undefined)[]; started: number }> {
  const sleep = opts.sleep ?? realSleep;
  const results: (R | undefined)[] = new Array(items.length).fill(undefined);
  let next = 0;
  let started = 0;
  const worker = async () => {
    for (;;) {
      if (opts.shouldStop?.()) return;
      const i = next++;
      if (i >= items.length) return;
      started++;
      results[i] = await job(items[i], i);
      if (opts.delayMs > 0 && next < items.length) await sleep(opts.delayMs);
    }
  };
  const n = Math.max(1, Math.min(opts.concurrency, items.length || 1));
  await Promise.all(Array.from({ length: n }, worker));
  return { results, started };
}
