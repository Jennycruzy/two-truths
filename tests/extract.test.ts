import { describe, expect, it } from "vitest";
import { extractPage, makeBatches, costUsd, creditsFor, type ExtractCache, type ExtractDeps, type ModelCallResult } from "../src/lib/extract.ts";
import type { ExtractedFact } from "../src/core/facts.ts";
import type { Snippet } from "../src/core/snippets.ts";

const snip = (i: number, text: string, extra: Partial<Snippet> = {}): Snippet => ({
  idx: i, text, offset: i * 100, kind: "sentence", headingPath: ["Page"], hash: `h${i}`, ...extra,
});

function memoryCache(): ExtractCache & { store: Map<string, ExtractedFact[]> } {
  const store = new Map<string, ExtractedFact[]>();
  return {
    store,
    async get(sha, hash) {
      return store.get(`${sha}|${hash}`) ?? null;
    },
    async put(sha, hash, facts) {
      store.set(`${sha}|${hash}`, facts);
    },
  };
}

const ok = (text: string, tokensIn = 100, tokensOut = 50): ModelCallResult => ({ ok: true, text, tokensIn, tokensOut, ms: 5 });
const reply = (snippets: unknown[]) => ok(JSON.stringify({ snippets }));
const fact = (quote: string, value: string, unit = "days") => ({ subject: "S", attribute: "retention", scope: "Free", value, unit, quote });

function deps(replies: ModelCallResult[], cache = memoryCache()) {
  const calls: { user: string }[] = [];
  let i = 0;
  const d: ExtractDeps = {
    cache,
    call: async (_sys, user) => {
      calls.push({ user });
      return replies[Math.min(i++, replies.length - 1)];
    },
    sleep: async () => undefined,
  };
  return { d, calls, cache };
}

const page = { url: "https://x.test/a", title: "A", sha: "sha1" };

describe("extractPage", () => {
  it("returns verified facts with their position and counts the tokens", async () => {
    const { d } = deps([reply([{ id: 1, facts: [fact("kept for 3 days", "3")] }])]);
    const r = await extractPage(d, page, [snip(1, "Backups are kept for 3 days.")]);
    expect(r.facts).toHaveLength(1);
    expect(r.facts[0]).toMatchObject({ value: "3", quote: "kept for 3 days", quoteOffset: 100 + 12, snippetHash: "h1" });
    expect(r.stats).toMatchObject({ calls: 1, tokensIn: 100, tokensOut: 50, factsReturned: 1, unanswered: 0 });
  });

  it("rejects and counts a fact whose quote is not on the page", async () => {
    const { d } = deps([reply([{ id: 1, facts: [fact("kept for 9 days", "9"), fact("kept for 3 days", "3")] }])]);
    const r = await extractPage(d, page, [snip(1, "Backups are kept for 3 days.")]);
    expect(r.facts).toHaveLength(1);
    expect(r.stats.rejected.quote_not_on_page).toBe(1);
  });

  it("rejects a fact whose value is not in its quote", async () => {
    const { d } = deps([reply([{ id: 1, facts: [fact("kept for 3 days", "7")] }]), reply([{ id: 1, facts: [] }])]);
    const r = await extractPage(d, page, [snip(1, "Backups are kept for 3 days.")]);
    expect(r.facts).toEqual([]);
    expect(r.stats.rejected.value_not_in_quote).toBe(1);
  });

  it("retries once when the reply is not JSON, and tells the model why", async () => {
    const { d, calls } = deps([ok("Sorry, here are the facts: none"), reply([{ id: 1, facts: [fact("kept for 3 days", "3")] }])]);
    const r = await extractPage(d, page, [snip(1, "Backups are kept for 3 days.")]);
    expect(r.facts).toHaveLength(1);
    expect(r.stats.calls).toBe(2);
    expect(r.stats.retries).toBe(1);
    expect(calls[1].user).toMatch(/previous reply was rejected/);
  });

  it("gives up on a single snippet after one retry and reports it unanswered", async () => {
    const { d } = deps([ok("nope"), ok("still nope")]);
    const r = await extractPage(d, page, [snip(1, "Backups are kept for 3 days.")]);
    expect(r.facts).toEqual([]);
    expect(r.stats.unanswered).toBe(1);
    expect(r.stats.calls).toBe(2);
  });

  it("never sends a snippet twice: the second run is answered from the cache", async () => {
    const first = deps([reply([{ id: 1, facts: [fact("kept for 3 days", "3")] }])]);
    await extractPage(first.d, page, [snip(1, "Backups are kept for 3 days.")]);
    const second = deps([ok("should not be called")], first.cache);
    const r = await extractPage(second.d, page, [snip(1, "Backups are kept for 3 days.")]);
    expect(second.calls).toHaveLength(0);
    expect(r.stats.cacheHits).toBe(1);
    expect(r.facts).toHaveLength(1);
  });

  it("caches a snippet with no facts so it is not asked again", async () => {
    const first = deps([reply([{ id: 1, facts: [] }])]);
    await extractPage(first.d, page, [snip(1, "Limit 5.")]);
    expect(first.cache.store.get("sha1|h1")).toEqual([]);
  });

  it("asks only for the snippets that are not cached", async () => {
    const cache = memoryCache();
    await cache.put("sha1", "h1", []);
    const { d, calls } = deps([reply([{ id: 1, facts: [fact("kept for 3 days", "3")] }])], cache);
    await extractPage(d, page, [snip(1, "Cached entry."), snip(2, "Backups are kept for 3 days.")]);
    expect(calls).toHaveLength(1);
    expect(calls[0].user).toContain("Backups are kept for 3 days.");
    expect(calls[0].user).not.toContain("Cached entry.");
  });

  it("asks again for snippets the model left out of a valid reply", async () => {
    const { d, calls } = deps([
      reply([{ id: 1, facts: [fact("5 days", "5")] }]),
      reply([{ id: 1, facts: [fact("6 days", "6")] }]),
    ]);
    const r = await extractPage(d, page, [snip(1, "It is 5 days."), snip(2, "It is 6 days.")]);
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(r.facts.map((f) => f.value).sort()).toEqual(["5", "6"]);
    expect(r.stats.unanswered).toBe(0);
  });

  it("drops duplicate facts from the same snippet", async () => {
    const f = fact("kept for 3 days", "3");
    const { d } = deps([reply([{ id: 1, facts: [f, f] }])]);
    const r = await extractPage(d, page, [snip(1, "Backups are kept for 3 days.")]);
    expect(r.facts).toHaveLength(1);
  });

  it("stops calling when the budget gate says so", async () => {
    const { d, calls } = deps([reply([{ id: 1, facts: [] }])]);
    const r = await extractPage({ ...d, allowCall: () => false }, page, [snip(1, "It is 5 days.")]);
    expect(calls).toHaveLength(0);
    expect(r.stats.unanswered).toBe(1);
  });

  it("logs every call with its token counts", async () => {
    const log: unknown[] = [];
    const { d } = deps([reply([{ id: 1, facts: [] }])]);
    await extractPage({ ...d, log: (e) => void log.push(e) }, page, [snip(1, "It is 5 days.")]);
    expect(log[0]).toMatchObject({ purpose: "extract", tokensIn: 100, tokensOut: 50, ok: true, retry: false });
  });

  describe("completeness follow-up", () => {
    const text = "3 databases, 20 active branches, 7-day backup retention";
    const partial = reply([{ id: 1, facts: [fact(text, "3", "databases"), fact(text, "20", "active branches")] }]);

    it("asks again, once, about a figure no fact covered, and keeps the fact it returns", async () => {
      const { d, calls } = deps([partial, reply([{ id: 1, facts: [fact(text, "7", "days")] }])]);
      const r = await extractPage(d, page, [snip(1, text)]);
      expect(calls).toHaveLength(2);
      expect(calls[1].user).toContain("Not listed yet: 7-day");
      expect(r.facts.map((f) => f.value).sort()).toEqual(["20", "3", "7"]);
      expect(r.stats).toMatchObject({ followUps: 1, followUpFacts: 1, calls: 2 });
    });

    it("does not ask again when every figure is covered", async () => {
      const full = reply([{ id: 1, facts: [fact(text, "3", "databases"), fact(text, "20", "active branches"), fact(text, "7", "days")] }]);
      const { d, calls } = deps([full]);
      const r = await extractPage(d, page, [snip(1, text)]);
      expect(calls).toHaveLength(1);
      expect(r.stats.followUps).toBe(0);
    });

    it("logs the second ask as a follow-up and never repeats it on a later run", async () => {
      const log: { purpose: string }[] = [];
      const first = deps([partial, reply([{ id: 1, facts: [] }])]);
      await extractPage({ ...first.d, log: (e) => void log.push(e) }, page, [snip(1, text)]);
      expect(log.map((l) => l.purpose)).toEqual(["extract", "follow_up"]);
      const second = deps([ok("should not be called")], first.cache);
      const r = await extractPage(second.d, page, [snip(1, text)]);
      expect(second.calls).toHaveLength(0);
      expect(r.facts).toHaveLength(2);
    });

    it("rejects a follow-up fact whose quote is not on the page", async () => {
      const { d } = deps([partial, reply([{ id: 1, facts: [fact("7-day backups", "7", "days")] }])]);
      const r = await extractPage(d, page, [snip(1, text)]);
      expect(r.facts).toHaveLength(2);
      expect(r.stats.rejected.quote_not_on_page).toBe(1);
    });
  });

  it("counts an invalid fact in a reply without failing the page", async () => {
    const { d } = deps([reply([{ id: 1, facts: [{ subject: "S" }, fact("kept for 3 days", "3")] }])]);
    const r = await extractPage(d, page, [snip(1, "Backups are kept for 3 days.")]);
    expect(r.facts).toHaveLength(1);
    expect(r.stats.factsInvalid).toBe(1);
  });

  it("retries after a failed call", async () => {
    const { d } = deps([{ ok: false, text: "", tokensIn: 0, tokensOut: 0, ms: 1, error: "503" }, reply([{ id: 1, facts: [fact("kept for 3 days", "3")] }])]);
    const r = await extractPage(d, page, [snip(1, "Backups are kept for 3 days.")]);
    expect(r.facts).toHaveLength(1);
    expect(r.stats.retries).toBe(1);
  });
});

describe("makeBatches", () => {
  it("keeps a small page in one batch", () => expect(makeBatches([snip(1, "a 1"), snip(2, "b 2")])).toHaveLength(1));
  it("splits a large page by size", () => {
    const big = Array.from({ length: 10 }, (_, i) => snip(i, "x".repeat(3000)));
    expect(makeBatches(big).length).toBeGreaterThan(1);
  });
  it("never makes an empty batch", () => expect(makeBatches([])).toEqual([]));
  it("keeps every snippet exactly once", () => {
    const many = Array.from({ length: 95 }, (_, i) => snip(i, "y 5 MB"));
    expect(makeBatches(many).flat().map((s) => s.idx)).toEqual(many.map((s) => s.idx));
  });
});

describe("cost", () => {
  it("prices haiku at $0.10 in and $0.50 out per million tokens", () => {
    expect(costUsd("claude-haiku-5-5", 1_000_000, 1_000_000)).toBeCloseTo(0.6, 10);
  });
  it("converts dollars to credits at 180 per dollar", () => expect(creditsFor(0.4)).toBeCloseTo(72, 10));
  it("refuses a model with no known price, so it can never count as free", () => expect(() => costUsd("nope", 5, 5)).toThrow("no price is known for model nope"));
});
