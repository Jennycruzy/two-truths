import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { testDb } from "./helpers/db.ts";
import { engineStatus } from "../src/lib/status.ts";
import { listClashes } from "../src/lib/store.ts";
import { groupReds } from "../src/lib/clash-view.ts";
import { siteFigures, totalFigures } from "../src/lib/numbers.ts";

/** One site: two red cards that share a fact (so the page shows one), one more red, and a grey. */
async function seed() {
  const d = await testDb();
  const [site] = await d.sql<{ id: number }>`INSERT INTO sites (domain, source, base_url, published_at) VALUES ('t.test', 'llms', 'https://t.test', NOW()) RETURNING id`;
  const [p1] = await d.sql<{ id: number }>`INSERT INTO pages (site_id, url, status, sha256, title, snippet_count) VALUES (${site.id}, 'https://t.test/a', 'read', 's1', 'A', 1) RETURNING id`;
  const [p2] = await d.sql<{ id: number }>`INSERT INTO pages (site_id, url, status, sha256, title, snippet_count) VALUES (${site.id}, 'https://t.test/b', 'read', 's2', 'B', 1) RETURNING id`;
  const [p3] = await d.sql<{ id: number }>`INSERT INTO pages (site_id, url, status, sha256, title, snippet_count) VALUES (${site.id}, 'https://t.test/c', 'read', 's3', 'C', 1) RETURNING id`;
  await d.sql`INSERT INTO pages (site_id, url, status, sha256, reason_code) VALUES (${site.id}, 'https://t.test/d', 'not_read', 's4', 'robots')`;
  const fact = async (p: number, sha: string, q: string, v: string, attr: string) => (await d.sql<{ id: number }>`INSERT INTO facts (page_id, page_sha, subject, attribute, quote, quote_offset, model, value_text, unit, qualifier, dimension, unit_norm) VALUES (${p}, ${sha}, 'S', ${attr}, ${q}, 0, 'm', ${v}, 'days', 'exact', 'time', 's') RETURNING id`)[0].id;
  const f1 = await fact(p1.id, "s1", "kept 3 days", "3", "retention");
  const f2 = await fact(p2.id, "s2", "kept 7 days", "7", "retention");
  const f3 = await fact(p3.id, "s3", "kept 7 days here", "7", "retention");
  const f4 = await fact(p3.id, "s3", "up to 9 days", "9", "other");
  const pair = async (a: number, b: number) => (await d.sql<{ id: number }>`INSERT INTO pairs (fact_a, fact_b, values_differ, kind, match_level, site_id) VALUES (${Math.min(a, b)}, ${Math.max(a, b)}, TRUE, 'differs', 'strict', ${site.id}) RETURNING id`)[0].id;
  const [x, y, z] = [await pair(f1, f2), await pair(f1, f3), await pair(f4, f2)];
  const clash = (pr: number, verdict: string, strength: string | null, agreeing: number) => d.sql`INSERT INTO clashes (pair_id, verdict, strength, agreeing, voted, fix_tokens_in, fix_tokens_out) VALUES (${pr}, ${verdict}, ${strength}, ${agreeing}, 3, 1, 1)`;
  await clash(x, "red", "3of3", 3);
  await clash(y, "red", "3of3", 3);
  await clash(z, "grey", null, 0);
  return { d, site: site.id };
}

describe("the numbers on a page and in the JSON", () => {
  it("are one list: the JSON carries the figures the check page shows, with the same labels and values", async () => {
    const { d, site } = await seed();
    const status = await engineStatus(d);
    const s = status.sites[0];
    const shown = groupReds(await listClashes(d, site));
    expect(s.cards).toEqual({ red: shown.length, redCheckedByHand: 0, redNotYetChecked: shown.length, grey: 1 });
    expect(s.figures).toEqual(siteFigures({ listed: s.listed, read: s.read, notRead: s.notRead, snippets: s.snippets, facts: s.facts, pairs: s.pairs, cards: s.cards }));
    const byKey = Object.fromEntries(s.figures.map((f) => [f.key, f.value]));
    expect(byKey).toMatchObject({ pagesListed: 4, pagesRead: 3, pagesNotRead: 1, factsExtracted: 4, redCards: shown.length, greyCards: 1 });
    // pairs are not in the figures a reader sees: they are counted in cards, and pairs live only in the funnel
    expect(byKey).not.toHaveProperty("pairsDifferentNumbers");
    expect(byKey.redCardsNotYetChecked).toBe(shown.length);
    expect(status.totalFigures).toEqual(totalFigures(status.totals));
    expect(status.totals).toMatchObject({ sites: 1, pagesRead: 3, facts: 4, pairs: 3 });
    await d.close();
  }, 60000);

  it("count the red cards the way the page does, and keep the jury's pair count under its own label", async () => {
    const { d } = await seed();
    const s = (await engineStatus(d)).sites[0];
    expect(s.cards.red).toBe(1);
    expect(s.jury).toMatchObject({ redPairs: 2, strongRedPairs: 2, greyPairs: 1 });
    expect(JSON.stringify(s)).not.toMatch(/"strongReds"|"reds"/);
    await d.close();
  }, 60000);

  it("a hand check moves a card from not yet checked to checked by hand, in the cards and in the figures", async () => {
    const { d } = await seed();
    await d.sql`UPDATE clashes SET hand_checked = TRUE WHERE verdict = 'red'`;
    const s = (await engineStatus(d)).sites[0];
    expect(s.cards).toMatchObject({ red: 1, redCheckedByHand: 1, redNotYetChecked: 0 });
    const byKey = Object.fromEntries(s.figures.map((f) => [f.key, f.value]));
    expect(byKey.redCardsCheckedByHand).toBe(1);
    expect(byKey.redCardsNotYetChecked).toBeUndefined();
    await d.close();
  }, 60000);

  it("the last extract run's fact count is labelled as that run's, not as the facts shown", async () => {
    const { d, site } = await seed();
    await d.sql`INSERT INTO runs (site_id, stage, stats, ended) VALUES (${site}, 'extract', ${JSON.stringify({ factsStored: 1694, stats: { rejected: { quote_not_on_page: 0, value_not_in_quote: 0 } } })}::jsonb, NOW())`;
    const s = (await engineStatus(d)).sites[0] as unknown as { lastExtract: Record<string, unknown> };
    expect(s.lastExtract).not.toHaveProperty("factsStored");
    expect(s.lastExtract.factsWrittenByThatRun).toBe(1694);
    await d.close();
  }, 60000);

  it("the check page and the landing strip show the figures from the status and count nothing themselves", () => {
    const check = readFileSync("src/pages/app/check.astro", "utf8");
    expect(check).toContain("site.figures.map");
    expect(check).not.toMatch(/checkedGroups\.length|waitingGroups\.length|site\.pairs\.(strict|loose|candidate)|site\.facts\b/);
    const landing = readFileSync("src/pages/index.astro", "utf8");
    expect(landing).toContain("totalFigures");
    expect(landing).not.toContain("getCensusNumbers");
  });

  it("the funnel runs from facts to red cards and the pair count is not the lead of the figures or the landing strip", async () => {
    const { d } = await seed();
    await d.sql`UPDATE clashes SET hand_checked = TRUE WHERE verdict = 'red'`;
    const status = await engineStatus(d);
    const s = status.sites[0];
    const v = Object.fromEntries(s.funnel.map((f) => [f.key, f.value]));
    expect(v.factsExtracted).toBe(4);
    expect(v.pairsDifferentNumbers).toBe(3);
    expect(v.pairsSameFactSameScope).toBe(2);
    expect(v.redCards).toBe(1);
    expect(v.redCardsCheckedByHand).toBe(1);
    // the steps add up: pairs = dated + grey + red + waiting + the rest
    const buckets = ["datedPage", "pairsGrey", "pairsSameFactSameScope", "pairsWaiting", "pairsOther"].reduce((n, k) => n + (v[k] ?? 0), 0);
    expect(buckets).toBe(v.pairsDifferentNumbers);
    const keys = s.figures.map((f) => f.key);
    expect(keys).not.toContain("pairsDifferentNumbers");
    expect(status.totalFigures.map((f) => f.key)).toEqual(["sites", "pagesRead", "facts", "redCardsCheckedByHand"]);
    expect(status.totals.pairs).toBe(3);
    await d.close();
  }, 60000);

  it("every page's figures for one site are the same: the status, the site page's own read, the funnel and the census row", async () => {
    const { d } = await seed();
    const { siteStatus } = await import("../src/lib/status.ts");
    const { listClashes } = await import("../src/lib/store.ts");
    const status = await engineStatus(d);
    const s = status.sites[0];
    const [row] = await d.sql<{ id: number; domain: string; source: string; read_plan: string | null; page_count: number | null }>`SELECT id, domain, source, read_plan, page_count FROM sites WHERE domain = ${s.domain}`;
    const own = await siteStatus(d, row, await listClashes(d, row.id));
    expect(own!.figures).toEqual(s.figures);
    expect(own!.funnel).toEqual(s.funnel);
    expect(own!.cards).toEqual(s.cards);
    const redCards = (k: string) => [...s.figures, ...s.funnel].filter((f) => f.key === k).map((f) => f.value);
    expect(new Set(redCards("redCardsCheckedByHand")).size).toBeLessThanOrEqual(1);
    expect(s.cards.red).toBe(s.funnel.find((f) => f.key === "redCards")!.value);
    for (const f of ["src/pages/app/site/[domain]/index.astro", "src/pages/app/check.astro", "src/pages/app/census.astro"]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).toMatch(/siteStatus|cachedEngineStatus|censusRows|sortSites/);
    }
    await d.close();
  }, 60000);

  it("the check page and census explain grey and lead with cards", () => {
    const check = readFileSync("src/pages/app/check.astro", "utf8");
    expect(check).toContain("site.funnel.filter");
    expect(check).toContain("Grey means different numbers, but not the same fact");
    const census = readFileSync("src/pages/app/census.astro", "utf8");
    expect(census).toContain("Red cards (checked by hand)");
    expect(census).toContain("pagesLabel(s)");
    expect(census).not.toContain("Pairs with different values");
  });
});
