import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseMarkdown } from "../src/core/markdown.ts";
import { layoutPage } from "../src/core/page.ts";
import { sha256Hex } from "../src/core/text.ts";
import { findPairs } from "../src/core/pair.ts";
import { FactSchema, verifyFact } from "../src/core/facts.ts";
import type { PageResult } from "../src/lib/fetcher.ts";
import * as store from "../src/lib/store.ts";
import { testDb } from "./helpers/db.ts";

const MD_A = "---\ntitle: Backup\n---\n\n## Retention\n\n| Plan | On-schedule backup retention |\n|---|---|\n| Free | 3 days |\n| Pro | 30 days |\n\nNothing numeric here.";
const MD_B = "---\ntitle: Plans\n---\n\n| Feature | Free | Pro |\n|---|---|---|\n| Netlify Database | 3 databases, 7-day backup retention | 50 databases, 30-day backup retention |";

const okPage = (url: string, md: string): PageResult => {
  const page = layoutPage(parseMarkdown(md));
  return { ok: true, url, mdUrl: `${url}.md`, contentKind: "md", httpStatus: 200, sha256: sha256Hex(page.text), page };
};

let db: Awaited<ReturnType<typeof testDb>>;
beforeAll(async () => {
  db = await testDb();
});
afterAll(async () => {
  await db.close();
});

describe("migrations", () => {
  it("apply cleanly in order on an empty database", async () => {
    const tables = await db.sql<{ table_name: string }>`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`;
    const names = tables.map((t) => t.table_name);
    for (const t of ["sites", "pages", "snippets", "facts", "pairs", "model_cache", "model_calls", "runs", "featured", "clashes", "votes"]) expect(names).toContain(t);
  });
});

describe("pages and snippets", () => {
  let siteId = 0;
  it("creates a site and updates it on the second call", async () => {
    siteId = await store.upsertSite(db, { domain: "x.test", source: "both", baseUrl: "https://x.test", mdStyle: "dot-md", pageCount: 3 });
    const again = await store.upsertSite(db, { domain: "x.test", source: "llms", baseUrl: "https://x.test", mdStyle: null, pageCount: 4 });
    expect(again).toBe(siteId);
    const [row] = await db.sql<{ source: string; page_count: number }>`SELECT source, page_count FROM sites WHERE id = ${siteId}`;
    expect(row).toEqual({ source: "llms", page_count: 4 });
  });

  it("stores a read page with its snippets", async () => {
    const r = await store.savePage(db, siteId, okPage("https://x.test/a", MD_A), "llms");
    expect(r).toMatchObject({ unchanged: false, snippets: 2 });
    const snips = await store.loadSnippets(db, r.pageId);
    expect(snips.map((s) => s.text)).toEqual(["Free | 3 days", "Pro | 30 days"]);
    expect(snips[0].tableHeader).toBe("Plan | On-schedule backup retention");
    expect(snips[0].headingPath).toEqual(["Backup", "Retention"]);
  });

  it("does not process a page again when its text hash is unchanged", async () => {
    const r = await store.savePage(db, siteId, okPage("https://x.test/a", MD_A), "llms");
    expect(r.unchanged).toBe(true);
    const [c] = await db.sql<{ n: number }>`SELECT count(*)::int AS n FROM snippets WHERE page_id = ${r.pageId}`;
    expect(c.n).toBe(2);
  });

  it("replaces the snippets when the page text changes", async () => {
    const r = await store.savePage(db, siteId, okPage("https://x.test/a", MD_A.replace("3 days", "5 days")), "llms");
    expect(r.unchanged).toBe(false);
    const snips = await store.loadSnippets(db, r.pageId);
    expect(snips[0].text).toBe("Free | 5 days");
    const [p] = await db.sql<{ last_changed: unknown }>`SELECT last_changed FROM pages WHERE id = ${r.pageId}`;
    expect(p.last_changed).not.toBeNull();
  });

  it("stores a page that could not be read, with its reason", async () => {
    const r = await store.savePage(db, siteId, { ok: false, url: "https://x.test/gone", reasonCode: "not_found", reason: "The page returned 404 (not found).", httpStatus: 404 }, "sitemap");
    expect(r.snippets).toBe(0);
    const [p] = await db.sql<{ status: string; reason: string; reason_code: string; http_status: number }>`SELECT status, reason, reason_code, http_status FROM pages WHERE id = ${r.pageId}`;
    expect(p).toEqual({ status: "not_read", reason: "The page returned 404 (not found).", reason_code: "not_found", http_status: 404 });
  });

  it("clears the snippets of a page that stops being readable", async () => {
    await store.savePage(db, siteId, okPage("https://x.test/flaky", MD_A), "llms");
    const r = await store.savePage(db, siteId, { ok: false, url: "https://x.test/flaky", reasonCode: "timeout", reason: "No answer within 15 seconds." }, "llms");
    expect(await store.loadSnippets(db, r.pageId)).toEqual([]);
  });

  it("summarises the crawl with reasons and the reduction ratio", async () => {
    await store.savePage(db, siteId, okPage("https://x.test/b", MD_B), "sitemap");
    const s = await store.crawlSummary(db, siteId);
    expect(s.listed).toBe(4);
    expect(s.read).toBe(2);
    expect(s.notRead).toBe(2);
    expect(s.notReadByReason).toEqual({ not_found: 1, timeout: 1 });
    expect(s.snippets).toBe(3);
    expect(s.reductionRatio).toBeGreaterThan(1);
    expect(s.charsAfter).toBeLessThan(s.charsBefore);
  });
});

describe("cache, facts and pairs", () => {
  let siteId = 0;
  const model = "claude-haiku-5-5/p1";
  const pageIds: Record<string, { id: number; sha: string }> = {};

  it("sets up two pages", async () => {
    siteId = await store.upsertSite(db, { domain: "y.test", source: "llms", baseUrl: "https://y.test", mdStyle: null, pageCount: 2 });
    for (const [url, md] of [["https://y.test/backup", MD_A], ["https://y.test/plans", MD_B]] as const) {
      const r = okPage(url, md);
      const saved = await store.savePage(db, siteId, r, "llms");
      pageIds[url] = { id: saved.pageId, sha: r.ok ? r.sha256 : "" };
    }
    expect((await store.pendingPages(db, siteId, model)).map((p) => p.url)).toEqual(["https://y.test/backup", "https://y.test/plans"]);
  });

  it("caches model output by page hash, snippet hash and model", async () => {
    await store.cachePut(db, "sha", "snip", model, "[]");
    await store.cachePut(db, "sha", "snip", model, '[{"ignored":true}]');
    expect(await store.cacheGet(db, "sha", "snip", model)).toBe("[]");
    expect(await store.cacheGet(db, "sha", "snip", "other/p1")).toBeNull();
    expect(await store.cacheGet(db, "other", "snip", model)).toBeNull();
  });

  it("logs a call and totals the tokens", async () => {
    await store.recordCall(db, null, "m", null, { purpose: "extract", snippets: 3, tokensIn: 100, tokensOut: 40, ms: 9, ok: true, retry: false });
    await store.recordCall(db, null, "m", null, { purpose: "extract", snippets: 1, tokensIn: 50, tokensOut: 10, ms: 9, ok: false, retry: true, note: "bad" });
    expect(await store.callTotals(db, "m")).toEqual({ calls: 2, tokensIn: 150, tokensOut: 50 });
  });

  it("saves facts, marks the page extracted, and pairs them across pages", async () => {
    const mk = (quote: string, value: string, unit: string, scope: string, attribute: string, sn: { text: string; offset: number }) => {
      const v = verifyFact(FactSchema.parse({ subject: "Netlify Database", attribute, scope, value, unit, quote }), sn);
      if (!v.ok) throw new Error("fixture fact rejected");
      return { ...v.fact, snippetHash: "s" };
    };
    const a = pageIds["https://y.test/backup"];
    const b = pageIds["https://y.test/plans"];
    const snA = (await store.loadSnippets(db, a.id))[0];
    const snB = (await store.loadSnippets(db, b.id))[0];
    await store.saveFacts(db, a, model, [mk("Free | 3 days", "3", "days", "Free plan", "on-schedule backup retention", snA)], true);
    await store.saveFacts(db, b, model, [mk("7-day backup retention", "7", "days", "Free plan", "backup retention", snB)], true);

    expect((await store.pendingPages(db, siteId, model)).map((p) => p.url)).toEqual([]);

    const facts = await store.loadPairFacts(db, siteId, model);
    expect(facts).toHaveLength(2);
    expect(facts[0].norm).toMatchObject({ dimension: "seconds", lo: 3 * 86400, qualifier: "exact" });

    const pairs = findPairs(facts);
    expect(pairs).toHaveLength(1);
    expect((await store.savePairs(db, siteId, pairs)).stored).toBe(1);
    expect((await store.savePairs(db, siteId, pairs)).stored).toBe(1);

    const listed = await store.listPairs(db, siteId);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ aValue: "3", bValue: "7", kind: "differs", level: "strict" });
  });

  it("saving facts again for the same page replaces them instead of duplicating", async () => {
    const a = pageIds["https://y.test/backup"];
    await store.saveFacts(db, a, model, [], true);
    const facts = await store.loadPairFacts(db, siteId, model);
    expect(facts).toHaveLength(1);
  });

  it("picks up a page finished before the completeness pass, and leaves it alone afterwards", async () => {
    const b = pageIds["https://y.test/plans"];
    await db.sql`UPDATE pages SET extracted_model = ${model} WHERE id = ${b.id}`;
    expect((await store.pendingPages(db, siteId, model)).map((p) => p.url)).toEqual(["https://y.test/plans"]);
    await store.saveFacts(db, b, model, [], true);
    expect((await store.pendingPages(db, siteId, model)).map((p) => p.url)).toEqual([]);
  });

  it("makes a page pending again when its text changes", async () => {
    const changed = okPage("https://y.test/backup", MD_A.replace("3 days", "4 days"));
    await store.savePage(db, siteId, changed, "llms");
    expect((await store.pendingPages(db, siteId, model)).map((p) => p.url)).toEqual(["https://y.test/backup"]);
  });

  it("stores unlimited as an infinite value and reads it back", async () => {
    const saved = await store.savePage(db, siteId, okPage("https://y.test/updates", "# Updates\n\nDependabot has no limit on open pull requests."), "llms");
    const sn = (await store.loadSnippets(db, saved.pageId))[0];
    const v = verifyFact(FactSchema.parse({ subject: "Dependabot", attribute: "open pull requests", scope: "", value: "unlimited", unit: "", quote: "no limit on open pull requests" }), sn);
    if (!v.ok) throw new Error("rejected");
    const [row] = await db.sql<{ sha256: string }>`SELECT sha256 FROM pages WHERE id = ${saved.pageId}`;
    await store.saveFacts(db, { id: saved.pageId, sha: row.sha256 }, model, [{ ...v.fact, snippetHash: sn.hash }], true);
    const facts = await store.loadPairFacts(db, siteId, model);
    const mine = facts.find((f) => f.pageKey === "https://y.test/updates");
    expect(mine?.norm).toMatchObject({ qualifier: "unlimited", dimension: "any" });
    expect(mine?.norm?.lo).toBe(Infinity);
  });
});

describe("filter version and lead-ins", () => {
  const MD_LEAD = "---\ntitle: Errors\n---\n\n## Limits\n\nLimits:\n\n- Security update pull requests: 10\n- Version update pull requests: 5 (configurable)\n";

  it("stores the lead-in of a snippet and reads it back", async () => {
    const siteId = await store.upsertSite(db, { domain: "lead.test", source: "llms", baseUrl: "https://lead.test", mdStyle: null, pageCount: 1 });
    const saved = await store.savePage(db, siteId, okPage("https://lead.test/errors", MD_LEAD), "llms");
    const snippets = await store.loadSnippets(db, saved.pageId);
    expect(snippets.find((s) => s.text.startsWith("Security"))?.lead).toBe("Limits:");
    expect(snippets.find((s) => s.text.startsWith("Version"))?.lead).toBe("Limits:");
  });

  it("reads a page again when the filter version is older, even though its text did not change", async () => {
    const siteId = await store.upsertSite(db, { domain: "ver.test", source: "llms", baseUrl: "https://ver.test", mdStyle: null, pageCount: 1 });
    const page = okPage("https://ver.test/a", MD_A);
    const first = await store.savePage(db, siteId, page, "llms");
    expect((await store.savePage(db, siteId, page, "llms")).unchanged).toBe(true);
    await db.sql`UPDATE pages SET filter_version = 1, extracted_sha = sha256, extracted_model = 'm' WHERE id = ${first.pageId}`;
    const again = await store.savePage(db, siteId, page, "llms");
    expect(again.unchanged).toBe(false);
    const [row] = await db.sql<{ extracted_sha: string | null; filter_version: number }>`SELECT extracted_sha, filter_version FROM pages WHERE id = ${first.pageId}`;
    expect(row.extracted_sha).toBeNull();
    expect(row.filter_version).toBeGreaterThan(1);
  });
});

describe("facts from different producers", () => {
  it("keeps a fact read by code and the same fact read by a model as two rows", async () => {
    const siteId = await store.upsertSite(db, { domain: "who.test", source: "llms", baseUrl: "https://who.test", mdStyle: null, pageCount: 1 });
    const page = okPage("https://who.test/plans", MD_B);
    const saved = await store.savePage(db, siteId, page, "llms");
    const sha = page.ok ? page.sha256 : "";
    const sn = (await store.loadSnippets(db, saved.pageId))[0];
    const v = verifyFact(FactSchema.parse({ subject: "Netlify Database", attribute: "backup retention", scope: "Free plan", value: "7", unit: "days", quote: "7-day backup retention" }), sn);
    if (!v.ok) throw new Error("fixture fact rejected");
    const fact = { ...v.fact, snippetHash: sn.hash };
    await store.saveFacts(db, { id: saved.pageId, sha }, "code", [fact], true);
    await store.saveFacts(db, { id: saved.pageId, sha }, "claude-haiku-5-5/p1", [fact], true);
    const rows = await db.sql<{ model: string }>`SELECT model FROM facts WHERE page_id = ${saved.pageId} ORDER BY model`;
    expect(rows.map((r) => r.model)).toEqual(["claude-haiku-5-5/p1", "code"]);
    expect(await store.loadPairFacts(db, siteId, "claude-haiku-5-5/p1")).toHaveLength(1);
  });
});

describe("the votes on file are exactly the votes behind the verdict", () => {
  const vote = { same_fact: true, same_scope: true, conflict: true, reason: "r" };
  const rec = (model: string, ok = true) => ({ model, vote: ok ? vote : null, ms: 1, tokensIn: 1, tokensOut: 1 });
  const MODELS = ["m1", "m2", "m3", "s1", "s2", "s3"];
  it("keeps only the models of the latest save, for any earlier and later set of models", async () => {
    const { testDb } = await import("./helpers/db.ts");
    const d = await testDb();
    const [s] = await d.sql<{ id: number }>`INSERT INTO sites (domain, source, base_url) VALUES ('v.test', 'llms', 'https://v.test') RETURNING id`;
    const [p] = await d.sql<{ id: number }>`INSERT INTO pages (site_id, url, status, sha256, title) VALUES (${s.id}, 'https://v.test/a', 'read', 'x', 'A') RETURNING id`;
    const f = async (q: string) => (await d.sql<{ id: number }>`INSERT INTO facts (page_id, page_sha, subject, attribute, quote, quote_offset, model, value_text, qualifier, dimension, unit_norm) VALUES (${p.id}, 'x', 'S', 'a', ${q}, 0, 'm', '1', 'exact', 'count', 'x') RETURNING id`)[0].id;
    const [fa, fb] = [await f("one"), await f("two")];
    const [pr] = await d.sql<{ id: number }>`INSERT INTO pairs (fact_a, fact_b, values_differ, kind, match_level, site_id) VALUES (${fa}, ${fb}, TRUE, 'differs', 'strict', ${s.id}) RETURNING id`;
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const subset = () => MODELS.filter(() => rnd() < 0.5);
    for (let round = 0; round < 25; round++) {
      const first = subset();
      await store.saveVotes(d, pr.id, first.map((m) => rec(m)));
      const second = subset();
      const failed = second.filter(() => rnd() < 0.3);
      await store.saveVotes(d, pr.id, second.map((m) => rec(m, !failed.includes(m))));
      const kept = (await d.sql<{ model: string }>`SELECT model FROM votes WHERE pair_id = ${pr.id} ORDER BY model`).map((v) => v.model);
      expect(kept).toEqual(second.filter((m) => !failed.includes(m)).sort());
    }
    await d.close();
  }, 30000);
  it("updates values_differ when a pair is found again with a different answer", async () => {
    const { testDb } = await import("./helpers/db.ts");
    const d = await testDb();
    const [s] = await d.sql<{ id: number }>`INSERT INTO sites (domain, source, base_url) VALUES ('w.test', 'llms', 'https://w.test') RETURNING id`;
    const [p] = await d.sql<{ id: number }>`INSERT INTO pages (site_id, url, status, sha256, title) VALUES (${s.id}, 'https://w.test/a', 'read', 'x', 'A') RETURNING id`;
    const f = async (q: string) => (await d.sql<{ id: number }>`INSERT INTO facts (page_id, page_sha, subject, attribute, quote, quote_offset, model, value_text, qualifier, dimension, unit_norm) VALUES (${p.id}, 'x', 'S', 'a', ${q}, 0, 'm', '1', 'exact', 'count', 'x') RETURNING id`)[0].id;
    const a = { id: await f("one") } as never as import("../src/core/pair.ts").PairFact;
    const b = { id: await f("two") } as never as import("../src/core/pair.ts").PairFact;
    const cand = (kind: "differs" | "unit_wording") => [{ a, b, kind, level: "strict" as const, note: "n" }];
    for (const write of [store.replacePairs, store.savePairs]) {
      await write(d, s.id, cand("differs"));
      expect((await d.sql<{ v: boolean }>`SELECT values_differ AS v FROM pairs`)[0].v).toBe(true);
      await write(d, s.id, cand("unit_wording"));
      expect((await d.sql<{ v: boolean; k: string }>`SELECT values_differ AS v, kind AS k FROM pairs`)[0]).toEqual({ v: false, k: "unit_wording" });
      await d.sql`DELETE FROM pairs`;
    }
    await d.close();
  }, 30000);

  it("stores a pair once when the same two facts are lined up twice in one run", async () => {
    const d = await testDb();
    const [s] = await d.sql<{ id: number }>`INSERT INTO sites (domain, source, base_url) VALUES ('dupe.test', 'llms', 'https://dupe.test') RETURNING id`;
    const [p] = await d.sql<{ id: number }>`INSERT INTO pages (site_id, url, status, sha256, title) VALUES (${s.id}, 'https://dupe.test/a', 'read', 'x', 'A') RETURNING id`;
    const fact = async (q: string) => (await d.sql<{ id: number }>`INSERT INTO facts (page_id, page_sha, subject, attribute, quote, quote_offset, model, value_text, qualifier, dimension, unit_norm) VALUES (${p.id}, 'x', 'S', 'a', ${q}, 0, 'm', '1', 'exact', 'count', 'x') RETURNING id`)[0].id;
    const a = { id: await fact("one") } as never as import("../src/core/pair.ts").PairFact;
    const b = { id: await fact("two") } as never as import("../src/core/pair.ts").PairFact;
    const same = [
      { a, b, kind: "differs" as const, level: "strict" as const, note: "first" },
      { a: b, b: a, kind: "differs" as const, level: "loose" as const, note: "second" },
    ];
    expect((await store.replacePairs(d, s.id, same)).stored).toBe(1);
    expect((await d.sql<{ n: string; level: string }>`SELECT note AS n, match_level AS level FROM pairs`)).toEqual([{ n: "first", level: "strict" }]);
    await d.close();
  }, 30000);
});
