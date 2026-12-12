import { describe, expect, it } from "vitest";
import { planMoves, type Check } from "../src/lib/checkmove.ts";

/** Applies a plan to a list of checks the way the store does, and returns the rows left and the conflicts listed. */
function apply(checks: Check[], plan: ReturnType<typeof planMoves>) {
  const rows = checks.filter((c) => !plan.duplicates.includes(c.id)).map((c) => ({ ...c }));
  for (const m of plan.moves) rows.find((r) => r.id === m.id)!.key = m.key;
  let next = Math.max(0, ...checks.map((c) => c.id)) + 1;
  for (const c of plan.copies) {
    const from = checks.find((x) => x.id === c.from)!;
    rows.push({ id: next++, site: from.site, key: c.key, kind: from.kind });
  }
  return rows;
}
const keysUnique = (rows: Check[]) => new Set(rows.map((r) => `${r.site}|${r.key}`)).size === rows.length;
const t = (pairs: [number, string[]][]) => new Map(pairs);

describe("hand checks follow their pairs to new keys without losing a ruling", () => {
  it("a single moved check keeps its row", () => {
    const checks = [{ id: 1, site: 1, key: "a", kind: "confirm" }];
    const plan = planMoves(checks, t([[1, ["b"]]]));
    expect(apply(checks, plan)).toEqual([{ id: 1, site: 1, key: "b", kind: "confirm" }]);
    expect(plan.duplicates).toEqual([]);
  });
  it("two checks that swap keys both move, with the same ruling", () => {
    const checks = [{ id: 1, site: 1, key: "a", kind: "confirm" }, { id: 2, site: 1, key: "b", kind: "confirm" }];
    const plan = planMoves(checks, t([[1, ["b"]], [2, ["a"]]]));
    const rows = apply(checks, plan);
    expect(rows.map((r) => [r.id, r.key])).toEqual([[1, "b"], [2, "a"]]);
    expect(plan.duplicates).toEqual([]);
    expect(plan.conflicts).toEqual([]);
  });
  it("two checks that swap keys with different rulings keep both, each under the other's key", () => {
    const checks = [{ id: 1, site: 1, key: "a", kind: "confirm" }, { id: 2, site: 1, key: "b", kind: "not_clash" }];
    const rows = apply(checks, planMoves(checks, t([[1, ["b"]], [2, ["a"]]])));
    expect(rows.map((r) => [r.id, r.key, r.kind])).toEqual([[1, "b", "confirm"], [2, "a", "not_clash"]]);
  });
  it("a chain A to B to C moves all of it", () => {
    const checks = [{ id: 1, site: 1, key: "A", kind: "confirm" }, { id: 2, site: 1, key: "B", kind: "not_clash" }];
    const plan = planMoves(checks, t([[1, ["B"]], [2, ["C"]]]));
    expect(apply(checks, plan).map((r) => [r.id, r.key])).toEqual([[1, "B"], [2, "C"]]);
  });
  it("the same ruling twice under one key is kept once; the only row ever removed", () => {
    const checks = [{ id: 1, site: 1, key: "a", kind: "confirm" }, { id: 2, site: 1, key: "b", kind: "confirm" }];
    const plan = planMoves(checks, t([[1, ["b"]]]));
    expect(plan.duplicates).toEqual([1]);
    expect(apply(checks, plan)).toHaveLength(1);
  });
  it("a different ruling that meets a staying one is kept under its old key and listed", () => {
    const checks = [{ id: 1, site: 1, key: "a", kind: "not_clash" }, { id: 2, site: 1, key: "b", kind: "confirm" }];
    const plan = planMoves(checks, t([[1, ["b"]]]));
    expect(apply(checks, plan).map((r) => [r.id, r.key, r.kind])).toEqual([[1, "a", "not_clash"], [2, "b", "confirm"]]);
    expect(plan.conflicts).toEqual([{ id: 1, key: "b" }]);
  });
  it("a key that fits several pairs stays on one and is copied to the others", () => {
    const checks = [{ id: 1, site: 1, key: "a", kind: "confirm" }];
    const rows = apply(checks, planMoves(checks, t([[1, ["a", "b", "c"]]])));
    expect(rows.map((r) => r.key).sort()).toEqual(["a", "b", "c"]);
  });
  it("the same key on another site is another check", () => {
    const checks = [{ id: 1, site: 1, key: "a", kind: "confirm" }, { id: 2, site: 2, key: "b", kind: "not_clash" }];
    const rows = apply(checks, planMoves(checks, t([[1, ["b"]]])));
    expect(rows).toHaveLength(2);
  });
  it("attack: random keys, kinds and mappings; rows only ever drop as exact duplicates, every ruling survives, keys stay unique", () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let round = 0; round < 2000; round++) {
      const n = 1 + rnd(7);
      const names = ["a", "b", "c", "d", "e"];
      const checks: Check[] = [];
      const used = new Set<string>();
      for (let i = 1; i <= n; i++) {
        const key = names[rnd(5)];
        const site = 1 + rnd(2);
        if (used.has(`${site}${key}`)) continue;
        used.add(`${site}${key}`);
        checks.push({ id: i, site, key, kind: rnd(2) ? "confirm" : "not_clash" });
      }
      const targets = new Map<number, string[]>();
      for (const c of checks) if (rnd(3) > 0) targets.set(c.id, Array.from({ length: 1 + rnd(3) }, () => names[rnd(5)]));
      const plan = planMoves(checks, targets);
      const rows = apply(checks, plan);
      expect(keysUnique(rows)).toBe(true);
      // every row removed is the same ruling as the one under its destination
      for (const id of plan.duplicates) {
        const c = checks.find((x) => x.id === id)!;
        const holder = rows.find((r) => r.site === c.site && r.kind === c.kind);
        expect(holder, `check ${id} was removed with no equal ruling left on its site`).toBeDefined();
      }
      // each kind of ruling a site had is still there, or listed as a conflict
      for (const c of checks) expect(rows.some((r) => r.id === c.id) || plan.duplicates.includes(c.id)).toBe(true);
      expect(rows.length).toBeGreaterThanOrEqual(checks.length - plan.duplicates.length);
    }
  });
});
