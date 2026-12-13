import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { testDb } from "./helpers/db.ts";
import * as store from "../src/lib/store.ts";

/** The tables whose rows a copy tags with its batch, and so must be filtered by every query a public page or route runs. */
const TAGGED = "pages|facts|pairs|clashes|scans|runs|model_calls";
const KEYWORDS = new Set(["ON", "WHERE", "JOIN", "LEFT", "ORDER", "GROUP", "AND", "USING", "INNER", "SET"]);

/** The text of one exported function, or a whole file. */
function body(file: string, fn?: string): string {
  const src = readFileSync(file, "utf8");
  if (!fn) return src;
  const start = src.indexOf(`export async function ${fn}(`);
  if (start < 0) throw new Error(`${fn} not found in ${file}`);
  const next = src.indexOf("\nexport ", start + 10);
  return src.slice(start, next < 0 ? undefined : next);
}

/** Every FROM or JOIN of a tagged table in the text that is not matched by `alias.import_batch IS NULL` (or the bare form for an unaliased table). */
function unfiltered(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(new RegExp(`\\b(?:FROM|JOIN)\\s+(${TAGGED})\\b(?:\\s+(\\w+))?`, "g"))) {
    const alias = m[2] && !KEYWORDS.has(m[2].toUpperCase()) ? m[2] : null;
    // an inner "NOT EXISTS (SELECT 1 FROM clashes c2 ...)" only asks whether a row exists for a visible pair
    if (alias && /^(c2|x)$/.test(alias)) continue;
    const ok = alias ? text.includes(`${alias}.import_batch IS NULL`) : /import_batch IS NULL/.test(text);
    if (!ok) out.push(`${m[1]}${alias ? " " + alias : ""}`);
  }
  return out;
}

describe("every query a public page or route runs ignores rows of an unpublished copy", () => {
  const queries: [string, string | undefined, string][] = [
    ["src/lib/store.ts", "listClashes", "the check page and the clash list"],
    ["src/lib/store.ts", "listPairs", "the paged status route"],
    ["src/lib/store.ts", "juryUsage", "the cost shown on the check page"],
    ["src/lib/store.ts", "crawlSummary", "pages read"],
    ["src/lib/store.ts", "lastScan", "the latest scan numbers"],
    ["src/lib/landing.ts", "getLandingCard", "the landing card"],
    ["src/lib/landing.ts", "getCensusNumbers", "the census numbers"],
    ["src/lib/store.ts", "callTotals", "the cost the engine counts"],
    ["src/lib/game.ts", "answerRound", "a game answer"],
    ["src/lib/livecheck.ts", "liveState", "the live check numbers"],
    ["src/lib/figures.ts", "figuresNow", "the figures strip"],
    ["src/lib/store.ts", "siteDesk", "the site desk"],
    ["src/lib/engagement.ts", "addFlag", "a reader report"],
    ["src/lib/engagement.ts", "submitFix", "a pasted fix link"],
    ["src/lib/status.ts", undefined, "the status and its cost"],
    ["src/pages/api/engine/status.ts", undefined, "the status route"],
  ];
  for (const [file, fn, what] of queries) {
    it(`${fn ?? file} (${what}) filters import_batch on every tagged table it reads`, () => {
      expect(unfiltered(body(file, fn))).toEqual([]);
    });
  }
  it("the checker itself notices a query that forgets the filter", () => {
    expect(unfiltered("SELECT 1 FROM pairs pr JOIN facts fa ON fa.id = pr.fact_a WHERE pr.import_batch IS NULL")).toEqual(["facts fa"]);
    expect(unfiltered("SELECT 1 FROM pages WHERE site_id = 1")).toEqual(["pages"]);
  });
  it("the site lookups of the pages use the published flag", () => {
    for (const f of ["src/lib/site-lookup.ts", "src/pages/app/check.astro", "src/pages/index.astro", "src/pages/api/engine/status.ts"]) expect(readFileSync(f, "utf8")).toContain("published_at IS NOT NULL");
  });

  it("a pair, a clash and their votes that belong to an unpublished batch are not listed or counted", async () => {
    const d = await testDb();
    const [site] = await d.sql<{ id: number }>`INSERT INTO sites (domain, source, base_url) VALUES ('t.test', 'llms', 'https://t.test') RETURNING id`;
    const [page] = await d.sql<{ id: number }>`INSERT INTO pages (site_id, url, status, sha256, title) VALUES (${site.id}, 'https://t.test/a', 'read', 's', 'T') RETURNING id`;
    const fact = async (q: string, v: string) => (await d.sql<{ id: number }>`INSERT INTO facts (page_id, page_sha, subject, attribute, quote, quote_offset, model, value_text, qualifier, dimension, unit_norm) VALUES (${page.id}, 's', 'S', 'a', ${q}, 0, 'm', ${v}, 'exact', 'time', 's') RETURNING id`)[0].id;
    const [f1, f2] = [await fact("3 days", "3"), await fact("7 days", "7")];
    const [b] = await d.sql<{ id: number }>`INSERT INTO import_batches (source) VALUES ('x') RETURNING id`;
    const [pr] = await d.sql<{ id: number }>`INSERT INTO pairs (fact_a, fact_b, values_differ, kind, match_level, site_id, import_batch) VALUES (${f1}, ${f2}, TRUE, 'differs', 'strict', ${site.id}, ${b.id}) RETURNING id`;
    await d.sql`INSERT INTO clashes (pair_id, verdict, strength, agreeing, voted, fix_tokens_in, fix_tokens_out, import_batch) VALUES (${pr.id}, 'red', '3of3', 3, 3, 10, 10, ${b.id})`;
    await d.sql`INSERT INTO votes (pair_id, model, same_fact, same_scope, conflict, tokens_in, tokens_out) VALUES (${pr.id}, 'm', TRUE, TRUE, TRUE, 5, 5)`;
    expect(await store.listPairs(d, site.id)).toHaveLength(0);
    expect(await store.listClashes(d, site.id)).toHaveLength(0);
    expect(await store.juryUsage(d, site.id)).toEqual([]);
    await d.sql`UPDATE pairs SET import_batch = NULL`;
    await d.sql`UPDATE clashes SET import_batch = NULL`;
    expect(await store.listPairs(d, site.id)).toHaveLength(1);
    expect((await store.juryUsage(d, site.id)).length).toBeGreaterThan(0);
    await d.close();
  }, 60000);
});
