import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { testDb } from "./helpers/db.ts";
import * as store from "../src/lib/store.ts";
import { addFlag } from "../src/lib/engagement.ts";
import { clashJson, clashMarkdown, llmsTxt } from "../src/lib/agent-view.ts";
import { isSolidRed } from "../src/lib/clash-view.ts";

async function seed() {
  const d = await testDb();
  const [site] = await d.sql<{ id: number }>`INSERT INTO sites (domain, source, base_url, published_at) VALUES ('t.test', 'llms', 'https://t.test', NOW()) RETURNING id`;
  const [page] = await d.sql<{ id: number }>`INSERT INTO pages (site_id, url, status, sha256, title) VALUES (${site.id}, 'https://t.test/a', 'read', 's', 'A page') RETURNING id`;
  const [page2] = await d.sql<{ id: number }>`INSERT INTO pages (site_id, url, status, sha256, title) VALUES (${site.id}, 'https://t.test/b', 'read', 's', 'B page') RETURNING id`;
  const fact = async (p: number, q: string, v: string) => (await d.sql<{ id: number }>`INSERT INTO facts (page_id, page_sha, subject, attribute, quote, quote_offset, model, value_text, unit, qualifier, dimension, unit_norm) VALUES (${p}, 's', 'Backups', 'retention', ${q}, 0, 'm', ${v}, 'days', 'exact', 'time', 's') RETURNING id`)[0].id;
  const ids: number[] = [];
  for (const [strength, agreeing, verdict] of [["3of3", 3, "red"], ["2of3", 2, "red"], [null, 1, "grey"]] as const) {
    const [f1, f2] = [await fact(page.id, `kept 3 days ${ids.length}`, "3"), await fact(page2.id, `kept 7 days ${ids.length}`, "7")];
    const [pr] = await d.sql<{ id: number }>`INSERT INTO pairs (fact_a, fact_b, values_differ, kind, match_level, site_id) VALUES (${f1}, ${f2}, TRUE, 'differs', 'strict', ${site.id}) RETURNING id`;
    const [c] = await d.sql<{ id: number }>`INSERT INTO clashes (pair_id, verdict, strength, agreeing, voted, fix_tokens_in, fix_tokens_out) VALUES (${pr.id}, ${verdict}, ${strength}, ${agreeing}, 3, 1, 1) RETURNING id`;
    await d.sql`INSERT INTO votes (pair_id, model, same_fact, same_scope, conflict, reason, tokens_in, tokens_out) VALUES (${pr.id}, 'claude-haiku-5-5', TRUE, TRUE, TRUE, 'both say retention', 1, 1)`;
    ids.push(c.id);
  }
  return { d, site: site.id, ids };
}

describe("cards for agents", () => {
  it("by default only a red that all three models agreed on or a person checked is listed", async () => {
    const { d, site, ids } = await seed();
    const shown = (await store.listClashes(d, site)).filter(isSolidRed);
    expect(shown.map((c) => c.id)).toEqual([ids[0]]);
    await store.handCheck(d, ids[1], { action: "confirm" });
    expect((await store.listClashes(d, site)).filter(isSolidRed).map((c) => c.id).sort()).toEqual([ids[0], ids[1]]);
    await store.handCheck(d, ids[0], { action: "not_clash", note: "different plan" });
    expect((await store.listClashes(d, site)).filter(isSolidRed).map((c) => c.id)).toEqual([ids[1]]);
    await d.close();
  }, 60000);

  it("a card under re-check is left out of the list", async () => {
    const { d, site, ids } = await seed();
    await addFlag(d, ids[0], "a", null);
    await addFlag(d, ids[0], "b", null);
    expect((await store.listClashes(d, site)).filter(isSolidRed)).toEqual([]);
    await d.close();
  }, 60000);

  it("the JSON has both quotes with links, the votes and a link to the Markdown copy", async () => {
    const { d, site, ids } = await seed();
    const [c] = await store.listClashes(d, site, { offset: 0, limit: 1, id: ids[0] });
    const j = clashJson(c, "https://x.test", "t.test", []);
    expect(j).toMatchObject({ id: ids[0], url: `https://x.test/app/site/t.test/clash/${ids[0]}`, markdown: `https://x.test/app/site/t.test/clash/${ids[0]}.md`, verdict: "red", strength: "3of3" });
    expect(j.a.url).toBe("https://t.test/a");
    expect(j.b.quote).toContain("7 days");
    expect(j.votes[0]).toMatchObject({ sameFact: true, reason: "both say retention" });
    await d.close();
  }, 60000);

  it("the Markdown copy carries the same quotes, links and status as the page", async () => {
    const { d, site, ids } = await seed();
    const [c] = await store.listClashes(d, site, { offset: 0, limit: 1, id: ids[0] });
    const md = clashMarkdown(c, "https://x.test", "t.test", { state: "red", fixes: [{ id: 1, url: "https://github.com/a/b/pull/1", kind: "pr", state: "open", review: "approved", mergedAt: null, checkedAt: null, title: null }] });
    expect(md.startsWith("# ")).toBe(true);
    expect(md).toContain("> kept 3 days 0");
    expect(md).toContain("> kept 7 days 0");
    expect(md).toContain("https://t.test/a");
    expect(md).toContain("- claude-haiku-5-5: same fact, same scope, conflict. both say retention");
    expect(md).toContain("- https://github.com/a/b/pull/1: Open, approved");
    expect(md).toContain("3 of 3 models agree");
    await d.close();
  }, 60000);

  it("llms.txt lists the pages, the API and every site", () => {
    const t = llmsTxt("https://x.test", ["a.test", "b.test"]);
    expect(t.startsWith("# Two Truths\n")).toBe(true);
    for (const u of ["https://x.test/app/check", "https://x.test/app/play", "https://x.test/app/census", "https://x.test/app/site/a.test", "https://x.test/app/site/b.test/feed.xml", "/api/clashes?site=", ".md", "Netlify AI Gateway", "Netlify Database"]) expect(t, u).toContain(u);
  });

  it("the routes limit callers, cap a page at 100 and read only published sites", () => {
    const api = readFileSync("src/pages/api/clashes/index.ts", "utf8");
    expect(api).toContain("allowRequest(db, callerBucket(\"clashes\"");
    expect(api).toContain("PAGE_MAX = 100");
    expect(api).toContain("findSite");
    expect(api).toContain("isSolidRed");
    expect(readFileSync("src/pages/app/site/[domain]/clash/[id].md.ts", "utf8")).toContain("findSite");
  });
});
