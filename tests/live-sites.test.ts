import { describe, expect, it } from "vitest";
import { CHIP_POOL, pickChips } from "../src/lib/live-sites.ts";

describe("live check suggestions", () => {
  it("there are at least eight to rotate from", () => expect(CHIP_POOL.length).toBeGreaterThanOrEqual(8));
  it("never offers a site that was checked recently", () => {
    const taken = new Set(CHIP_POOL.slice(0, 4).map((c) => c.host));
    for (const h of [0, 1, 2, 5, 30]) {
      const chips = pickChips(CHIP_POOL, taken, 5, () => h * 3600_000);
      expect(chips).toHaveLength(5);
      for (const c of chips) expect(taken.has(c.host)).toBe(false);
    }
  });
  it("rotates by the hour", () => {
    const a = pickChips(CHIP_POOL, new Set(), 3, () => 0).map((c) => c.host);
    const b = pickChips(CHIP_POOL, new Set(), 3, () => 3600_000).map((c) => c.host);
    expect(a).not.toEqual(b);
  });
  it("offers nothing when every site was taken", () => expect(pickChips(CHIP_POOL, new Set(CHIP_POOL.map((c) => c.host)))).toEqual([]));
});
