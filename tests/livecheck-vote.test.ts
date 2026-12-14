import { describe, expect, it } from "vitest";
import { testDb } from "./helpers/db.ts";
import { fakeFetch, fakeModel } from "./helpers/fakes.ts";
import { runLiveCheck, startCheck, liveState, EXTRACT_CONCURRENCY, MIN_JURY_PAIRS, gate, type LiveDeps } from "../src/lib/livecheck.ts";
import { closestPairs, type PairFact } from "../src/core/pair.ts";
import { JURY_SYSTEM } from "../src/core/jury.ts";
import { normaliseFactValue } from "../src/core/units.ts";

const yes = JSON.stringify({ same_fact: true, same_scope: true, conflict: true, reason: "Same plan and same retention, different days." });
const deps = (over: Partial<LiveDeps> = {}): LiveDeps => ({
  fetchImpl: fakeFetch, userAgent: "t", delayMs: 0, sleep: async () => undefined,
  callExtract: async (s, u) => fakeModel(s, u),
  callJury: async (_m, system) => ({ ok: true, text: system === JURY_SYSTEM ? yes : '{"sentence":"x"}', tokensIn: 400, tokensOut: 50, ms: 5 }),
  ...over,
});
const fact = (id: number, page: string, attribute: string, value: string, unit: string): PairFact => ({ id, pageKey: page, quoteOffset: 0, subject: "Backups", attribute, scope: "", valueText: value, unit, quote: `${attribute} ${value} ${unit}`, norm: normaliseFactValue(value, unit) });

describe("the jury always has something to vote on", () => {
  it("takes the closest facts on two pages with the same attribute words and different numbers", () => {
    const facts = [fact(1, "a", "backup retention", "3", "days"), fact(2, "b", "backup retention period", "7", "days"), fact(3, "c", "seat price", "10", "USD"), fact(4, "a", "backup retention", "3", "days")];
    const out = closestPairs(facts, 3);
    expect(out.length).toBeGreaterThanOrEqual(1);
    expect([out[0].a.pageKey, out[0].b.pageKey].sort()).toEqual(["a", "b"]);
    expect(out[0].level).toBe("candidate");
  });
  it("never pairs two facts on one page, or equal numbers", () => {
    const out = closestPairs([fact(1, "a", "backup retention", "3", "days"), fact(2, "a", "backup retention", "7", "days"), fact(3, "b", "backup retention", "3", "days")], 3);
    expect(out.map((x) => [x.a.id, x.b.id].sort())).toEqual([[2, 3]]);
  });
  it("keeps at most six reading calls in flight and asks for at least three pairs", async () => {
    expect(EXTRACT_CONCURRENCY).toBeGreaterThanOrEqual(4);
    expect(EXTRACT_CONCURRENCY).toBeLessThanOrEqual(6);
    expect(MIN_JURY_PAIRS).toBe(3);
    const g = gate(EXTRACT_CONCURRENCY);
    let now = 0, peak = 0;
    await Promise.all(Array.from({ length: 30 }, () => g(async () => { now++; peak = Math.max(peak, now); await new Promise((r) => setTimeout(r, 5)); now--; })));
    expect(peak).toBe(EXTRACT_CONCURRENCY);
  });
});

describe("what a live check streams", () => {
  it("names each page it read with its fact count and an example, and each pair the jury decided with a reason", async () => {
    const d = await testDb();
    const now = Date.parse("2026-12-13T10:00:00Z");
    const s = await startCheck(d, { input: "x.test", bucket: "v", now: () => now, fetchImpl: fakeFetch, resolve: async () => ["93.184.216.34"] });
    const id = (s as { id: number }).id;
    expect((await runLiveCheck(d, id, deps({ now: () => now }))).status).toBe("done");
    const ev = (await liveState(d, id, 0, () => now))!.events;
    const pages = ev.filter((e) => e.kind === "page").map((e) => e.body);
    expect(pages.length).toBeGreaterThan(0);
    for (const p of pages) expect(p).toMatchObject({ title: expect.any(String), facts: expect.any(Number) });
    expect(pages.some((p) => typeof p.example === "string" && (p.example as string).length > 0)).toBe(true);
    const pairs = ev.filter((e) => e.kind === "pair").map((e) => e.body);
    expect(pairs.length).toBeGreaterThan(0);
    expect(pairs[0]).toMatchObject({ verdict: expect.stringMatching(/red|grey/), why: expect.any(String) });
    const votes = ev.filter((e) => e.kind === "gateway" && e.body.purpose === "vote on a pair");
    expect(new Set(votes.map((v) => v.body.provider)).size).toBe(3);
    await d.close();
  }, 60000);
});
