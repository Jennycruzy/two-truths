import { beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { testDb } from "./helpers/db.ts";
import { engineStatus } from "../src/lib/status.ts";
import { cachedRounds, eligibleRounds, answerRound, isReviewed } from "../src/lib/game.ts";
import { cachedJson } from "../src/lib/cache.ts";
import { cachedFigures, providerOf } from "../src/lib/figures.ts";
import { fixOptions } from "../src/lib/clash-view.ts";

let db: Awaited<ReturnType<typeof testDb>>;
vi.mock("../src/lib/db.ts", async (orig) => ({ ...(await orig<typeof import("../src/lib/db.ts")>()), openDb: () => db }));
const { GET: clashesGet } = await import("../src/pages/api/clashes/index.ts");

/** A site with two red cards that share a fact (one card on the page), one more red, and a grey. `scan` is the kind of its latest scan. */
async function seedSite(d: typeof db, domain: string, scan: "census" | "live", o: { handChecked?: boolean } = {}) {
  const [site] = await d.sql<{ id: number }>`INSERT INTO sites (domain, source, base_url, published_at) VALUES (${domain}, 'llms', ${"https://" + domain}, NOW()) RETURNING id`;
  await d.sql`INSERT INTO scans (site_id, kind, ended, pages_read, pages_skipped, facts, reds, greys, credits_used) VALUES (${site.id}, ${scan}, NOW(), 3, 0, 4, 2, 1, 1)`;
  const page = async (n: number) => (await d.sql<{ id: number }>`INSERT INTO pages (site_id, url, status, sha256, title, snippet_count) VALUES (${site.id}, ${`https://${domain}/${n}`}, 'read', ${domain + n}, ${"Page " + n}, 1) RETURNING id`)[0].id;
  const [p1, p2, p3] = [await page(1), await page(2), await page(3)];
  const fact = async (p: number, n: number, q: string, v: string, attr: string) => (await d.sql<{ id: number }>`INSERT INTO facts (page_id, page_sha, subject, attribute, quote, quote_offset, model, value_text, unit, qualifier, dimension, unit_norm) VALUES (${p}, ${domain + n}, 'S', ${attr}, ${q}, 0, 'm', ${v}, 'days', 'exact', 'time', 's') RETURNING id`)[0].id;
  const f1 = await fact(p1, 1, "kept 3 days", "3", "retention");
  const f2 = await fact(p2, 2, "kept 7 days", "7", "retention");
  const f3 = await fact(p3, 3, "kept 7 days here", "7", "retention");
  const f4 = await fact(p3, 3, "up to 9 days", "9", "other");
  const pair = async (a: number, b: number) => (await d.sql<{ id: number }>`INSERT INTO pairs (fact_a, fact_b, values_differ, kind, match_level, site_id) VALUES (${Math.min(a, b)}, ${Math.max(a, b)}, TRUE, 'differs', 'strict', ${site.id}) RETURNING id`)[0].id;
  const [x, y, z] = [await pair(f1, f2), await pair(f1, f3), await pair(f4, f2)];
  const clash = async (pr: number, verdict: string, agreeing: number, hand: boolean) => (await d.sql<{ id: number }>`INSERT INTO clashes (pair_id, verdict, strength, agreeing, voted, hand_checked, fix_tokens_in, fix_tokens_out) VALUES (${pr}, ${verdict}, ${verdict === "red" ? "3of3" : null}, ${agreeing}, 3, ${hand}, 1, 1) RETURNING id`)[0].id;
  const hand = !!o.handChecked;
  return { siteId: site.id, red1: await clash(x, "red", 3, hand), red2: await clash(y, "red", 3, hand), grey: await clash(z, "grey", 0, false) };
}

beforeAll(async () => { db = await testDb(); }, 60000);

describe("/api/clashes counts red cards as the page does", () => {
  it("lists a card once when two red cards share a fact, and its total is the status JSON's red card count", async () => {
    const d = await testDb();
    db = d;
    const s = await seedSite(d, "t.test", "census");
    const status = (await engineStatus(d)).sites.find((x) => x.domain === "t.test")!;
    const r = await clashesGet({ url: new URL("https://x.test/api/clashes?site=t.test"), clientAddress: "9.9.9.9" } as never);
    const body = await r.json();
    expect(body.total).toBe(status.cards.red);
    expect(body.clashes).toHaveLength(status.cards.red);
    expect(status.cards.red).toBe(1);
    expect(body.clashes[0].sameCardAs.sort()).toEqual([s.red1, s.red2].sort());
    const all = await (await clashesGet({ url: new URL("https://x.test/api/clashes?site=t.test&all=1"), clientAddress: "9.9.9.8" } as never)).json();
    expect(all.total).toBe(status.cards.red + status.cards.grey);
    await d.close();
  }, 60000);
});

describe("the game deals only reviewed rounds", () => {
  it("uses every card of a census site, and from another site only cards a person checked", async () => {
    const d = await testDb();
    await seedSite(d, "docs.netlify.com", "census", { handChecked: true });
    const unchecked = await seedSite(d, "live.example.com", "live");
    const checked = await seedSite(d, "other.example.com", "live", { handChecked: true });
    const rounds = await eligibleRounds(d);
    const sites = new Set(rounds.map((r) => r.round.site));
    expect(sites.has("docs.netlify.com")).toBe(true);
    expect(sites.has("live.example.com")).toBe(false);
    const other = rounds.filter((r) => r.round.site === "other.example.com");
    expect(other.map((r) => r.truth)).toEqual(["clash"]);
    expect(other[0].round.id).toBeOneOf([checked.red1, checked.red2]);
    // a play on an unreviewed live card is not accepted and not stored
    expect(await answerRound(d, unchecked.red1, "clash")).toBeNull();
    expect(await d.sql`SELECT 1 FROM plays WHERE clash_id = ${unchecked.red1}`).toHaveLength(0);
    expect(await answerRound(d, checked.red1, "clash")).not.toBeNull();
    const none = { handChecked: false, checkedNotClash: false };
    expect(isReviewed({ ...none, verdict: "red" }, false)).toBe(false);
    // a red card of a census edition waits for the hand check like any other; a grey card of one does not
    expect(isReviewed({ ...none, verdict: "red" }, true)).toBe(false);
    expect(isReviewed({ ...none, verdict: "grey" }, true)).toBe(true);
    expect(isReviewed({ ...none, verdict: "grey" }, false)).toBe(false);
    expect(isReviewed({ handChecked: true, checkedNotClash: false, verdict: "red" }, false)).toBe(true);
    await d.close();
  }, 60000);

  it("keeps the eligible rounds for five minutes instead of reading every site on each load", async () => {
    const d = await testDb();
    await seedSite(d, "docs.netlify.com", "census");
    const t = Date.now();
    const first = await cachedRounds(d, () => t);
    expect(first.length).toBeGreaterThan(0);
    await d.sql`DELETE FROM clashes`;
    expect(await cachedRounds(d, () => t + 60_000)).toEqual(first);
    expect(await cachedRounds(d, () => t + 6 * 60_000)).toEqual([]);
    expect(readFileSync("src/pages/app/play.astro", "utf8")).toContain("cachedRounds");
    expect(readFileSync("src/pages/app/play.astro", "utf8")).not.toContain("eligibleRounds");
    await d.close();
  }, 60000);

  it("says in words when a round is not from Netlify", () => {
    expect(readFileSync("src/scripts/play.ts", "utf8")).toContain("not Netlify");
  });
});

describe("a cached reading", () => {
  it("is worked out by one request when it expires, however many ask at once", async () => {
    const d = await testDb();
    let runs = 0;
    const compute = async () => { runs++; await new Promise((r) => setTimeout(r, 30)); return { n: runs }; };
    const t = Date.now();
    const got = await Promise.all(Array.from({ length: 8 }, () => cachedJson(d, "x", 1000, compute, { now: () => t })));
    expect(runs).toBe(1);
    expect(got.every((g) => g.n === 1)).toBe(true);
    await d.close();
  }, 60000);

  it("gives up on a reading that takes too long and serves the old copy, or fails when there is none", async () => {
    const d = await testDb();
    const slow = () => new Promise<{ n: number }>((ok) => setTimeout(() => ok({ n: 2 }), 500));
    await expect(cachedJson(d, "y", 1000, slow, { timeoutMs: 20 })).rejects.toThrow("timed out");
    await d.sql`INSERT INTO status_cache (name, body, computed_at) VALUES ('y', '{"n":1}'::jsonb, NOW() - interval '1 hour')`;
    expect(await cachedJson(d, "y", 1000, slow, { timeoutMs: 20 })).toEqual({ n: 1 });
    await d.close();
  }, 60000);

  it("the figures use it with a timeout", async () => {
    const d = await testDb();
    const f = await cachedFigures(d);
    expect(f).toMatchObject({ calls: 0, providers: [] });
    expect(readFileSync("src/lib/figures.ts", "utf8")).toMatch(/cachedJson\(db, "figures".*timeoutMs/);
    await d.close();
  }, 60000);
});

describe("provider names", () => {
  it("drops only a leading provider name, so a model name with a slash is still read", () => {
    expect(providerOf("claude-haiku-5-5/p1")).toBe("Anthropic");
    expect(providerOf("anthropic/claude-haiku-5-5")).toBe("Anthropic");
    expect(providerOf("openai/gpt-5.4-nano")).toBe("OpenAI");
    expect(providerOf("gpt-5.4-nano")).toBe("OpenAI");
    expect(providerOf("google/gemini-3.8-flash")).toBe("Google");
    expect(providerOf("gemini-3.8-flash/x")).toBe("Google");
    expect(providerOf("mystery/model")).toBe("other");
  });
});

describe("the fix line", () => {
  it("does not repeat the scope beside a wording that already carries it", () => {
    const side = (o: object) => ({ url: "u", title: "t", quote: "", tableHeader: null, scope: null, value: null, unit: null, ...o });
    const [a, b] = fixOptions({ a: side({ quote: "On-schedule backup retention · Free: 3 days", scope: "Free", value: "3", unit: "days" }), b: side({ quote: "Free plan keeps 7 days of backups", scope: "Free plan", value: "7", unit: "days" }) } as never);
    expect(a.wording).toContain("Free");
    expect(a.scope).toBeNull();
    expect(b.scope).toBeNull();
    const [c] = fixOptions({ a: side({ quote: "keeps 3 days", scope: "Pro", value: "3", unit: "days" }), b: side({ quote: "keeps 7 days", scope: "Pro", value: "7", unit: "days" }) } as never);
    expect(c.scope).toBe("Pro");
  });
});

describe("the census", () => {
  it("marks live checks with their page count and splits the red card numbers into labelled columns", async () => {
    const d = await testDb();
    await seedSite(d, "docs.netlify.com", "census");
    await seedSite(d, "small.example.com", "live");
    const sites = (await engineStatus(d)).sites;
    expect(sites.find((s) => s.domain === "docs.netlify.com")!.edition).toBe("census");
    expect(sites.find((s) => s.domain === "small.example.com")!.edition).toBe("live");
    const src = readFileSync("src/pages/app/census.astro", "utf8");
    expect(src).toContain("pagesLabel(s)");
    expect(readFileSync("src/lib/census-view.ts", "utf8")).toContain("pages, live check");
    expect(src).toContain('data-label="Red cards checked by hand"');
    expect(src).not.toContain("}, {n(s.cards.redCheckedByHand)}");
    expect(src).not.toContain("read in full yet");
    expect(src).not.toMatch(/has read in full\./);
    await d.close();
  }, 60000);
});
