import { describe, expect, it } from "vitest";
import { runPool } from "../src/lib/pool.ts";

const tick = () => new Promise<void>((r) => setTimeout(r, 1));

describe("runPool", () => {
  it("runs every job and keeps results in input order", async () => {
    const { results } = await runPool([1, 2, 3, 4, 5], async (n) => n * 2, { concurrency: 2, delayMs: 0 });
    expect(results).toEqual([2, 4, 6, 8, 10]);
  });

  it("never runs more than the concurrency limit at once", async () => {
    let running = 0;
    let peak = 0;
    await runPool(Array.from({ length: 12 }, (_, i) => i), async () => {
      running++;
      peak = Math.max(peak, running);
      await tick();
      running--;
    }, { concurrency: 4, delayMs: 0 });
    expect(peak).toBe(4);
  });

  it("waits between jobs on the same worker", async () => {
    const waits: number[] = [];
    await runPool([1, 2, 3], async () => undefined, { concurrency: 1, delayMs: 250, sleep: async (ms) => void waits.push(ms) });
    expect(waits).toEqual([250, 250]);
  });

  it("does not wait after the last job", async () => {
    const waits: number[] = [];
    await runPool([1], async () => undefined, { concurrency: 4, delayMs: 250, sleep: async (ms) => void waits.push(ms) });
    expect(waits).toEqual([]);
  });

  it("stops taking jobs when asked to", async () => {
    let done = 0;
    const { started } = await runPool(Array.from({ length: 10 }, (_, i) => i), async () => {
      done++;
    }, { concurrency: 1, delayMs: 0, shouldStop: () => done >= 3 });
    expect(started).toBe(3);
  });

  it("handles an empty list", async () => {
    expect((await runPool([], async () => 1, { concurrency: 4, delayMs: 0 })).results).toEqual([]);
  });
});
