import { createServer, type Server } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDb } from "./helpers/db.ts";
import { abandonBatch, exportRows, importRows, listBatches, manifest, TABLES, TransferError } from "../src/lib/transfer.ts";
import { runCrawl, runExtract, runPair, runJury } from "../src/lib/engine.ts";
import { MODEL_KEY } from "../src/lib/extract.ts";
import { JURY_MEMBERS } from "../src/core/jury.ts";
import * as store from "../src/lib/store.ts";
import { fakeFetch, fakeModel } from "./helpers/fakes.ts";
import { engineStatus } from "../src/lib/status.ts";
import { listClashes } from "../src/lib/store.ts";
import { getCensusNumbers, getLandingCard, landingDue } from "../src/lib/landing.ts";

const run = promisify(execFile);
type Db = Awaited<ReturnType<typeof testDb>>;

/** A deployment's two routes over a database, as a local server. */
function serve(db: Db, opts: { failImportAt?: number; failAfterWriteAt?: number; loseLastAnswer?: boolean } = {}): Promise<{ server: Server; url: string; imports: () => number }> {
  let imports = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    try {
      if (req.method === "GET" && url.pathname === "/api/engine/export") {
        const table = url.searchParams.get("table");
        if (!table) return send(200, { ok: true, order: TABLES.map((t) => t.name), ...(await manifest(db)) });
        return send(200, { ok: true, rows: await exportRows(db, table, Number(url.searchParams.get("offset")), Number(url.searchParams.get("limit"))) });
      }
      if (req.method === "GET" && url.pathname === "/api/engine/import-batches") return send(200, { ok: true, batches: await listBatches(db) });
      if (req.method === "POST" && url.pathname === "/api/engine/import") {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        imports++;
        if (opts.failImportAt === imports) return send(500, { ok: false, error: "the import failed" });
        const body = JSON.parse(Buffer.concat(chunks).toString());
        const done = await importRows(db, body);
        // the target published, and the answer never arrives
        if (opts.loseLastAnswer && body.publish) return send(500, { ok: false, error: "the answer was lost" });
        // the rows are in, and the answer is lost
        if (opts.failAfterWriteAt === imports) {
          // a request that died part way has written rows but never reached the line that keeps its place
          await db.sql`UPDATE import_batches SET progress = NULL`;
          return send(500, { ok: false, error: "the request failed part way" });
        }
        return send(200, { ok: true, ...done });
      }
      send(404, {});
    } catch (e) {
      send(e instanceof TransferError ? e.status : 500, { ok: false, error: e instanceof Error ? e.message : "failed" });
    }
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, imports: () => imports })));
}

const filled = async () => {
  const d = await testDb();
  const crawl = await runCrawl(d, { baseUrl: "https://x.test", census: true, cap: 60, userAgent: "ua", fetchImpl: fakeFetch, sleep: async () => undefined, delayMs: 0 });
  await runExtract(d, { siteId: crawl.siteId, model: "claude-haiku-5-5", call: fakeModel, budgetUsd: 1, sleep: async () => undefined });
  await runPair(d, crawl.siteId, "claude-haiku-5-5");
  const yes = JSON.stringify({ same_fact: true, same_scope: true, conflict: true, reason: "Same plan and same retention." });
  await runJury(d, crawl.siteId, "claude-haiku-5-5", { members: JURY_MEMBERS, call: async (_m, system) => ({ ok: true, text: system.startsWith("You compare") ? yes : '{"sentence":"x"}', tokensIn: 1, tokensOut: 1, ms: 1 }), budgetUsd: 1, sleep: async () => undefined });
  await store.saveScan(d, crawl.siteId, { pagesRead: 3, pagesSkipped: 3, facts: 4, reds: 1, greys: 0, credits: 1 });
  return d;
};

const script = (from: string, to: string, extra: string[], env: Record<string, string> = {}) =>
  run("node", ["scripts/copy-edition.ts", "--from", from, "--to", to, ...extra], { env: { ...process.env, PROBE_TOKEN: "t", COPY_MAX_ROWS: "6", ...env }, cwd: process.cwd() }).then(
    (r) => ({ code: 0, out: r.stdout + r.stderr }),
    (e: { code: number; stdout: string; stderr: string }) => ({ code: e.code, out: e.stdout + e.stderr }),
  );

const payload = async (d: Db) => {
  const tables: Record<string, Record<string, unknown>[]> = {};
  for (const t of TABLES) tables[t.name] = await exportRows(d, t.name, 0, 5000);
  return { source: "src", tables };
};
const count = async (d: Db, sql: string) => (await d.sql<{ n: number }>(Object.assign([sql], { raw: [sql] }) as never))[0].n;

/** What the target's own landing function leaves behind: a site, pages, facts and a run, whose ids overlap the edition's. */
async function ownRows(d: Db) {
  const [site] = await d.sql<{ id: number }>`INSERT INTO sites (domain, source, base_url) VALUES ('docs.own.test', 'llms', 'https://docs.own.test') RETURNING id`;
  const [page] = await d.sql<{ id: number }>`INSERT INTO pages (site_id, url, status, sha256, title) VALUES (${site.id}, 'https://docs.own.test/a', 'read', 'ownsha', 'A') RETURNING id`;
  await d.sql`INSERT INTO facts (page_id, page_sha, subject, attribute, scope, quote, quote_offset, model, value_text, qualifier, dimension, unit_norm)
    VALUES (${page.id}, 'ownsha', 'S', 'limit', '', 'The limit is 5 MB', 0, 'm', '5', 'exact', 'size', 'B')`;
  await d.sql`INSERT INTO runs (site_id, stage, census, stats) VALUES (${site.id}, 'landing', FALSE, '{}'::jsonb)`;
  return site.id;
}

describe("copying an edition into a database that has its own rows", () => {
  let src: Db;
  beforeAll(async () => {
    src = await filled();
  }, 60000);
  afterAll(async () => {
    await src.close();
  });

  it("adds the edition next to the target's own site, pages, facts and runs, whose ids overlap, and leaves the own rows alone", async () => {
    const dst = await testDb();
    const own = await ownRows(dst);
    const ownBefore = await count(dst, "SELECT count(*)::int AS n FROM facts WHERE page_sha = 'ownsha'");
    const first = await importRows(dst, { ...(await payload(src)), fresh: true, publish: true });
    const m = (await manifest(src)).tables;
    expect(first.inserted.sites).toBe(m.sites);
    expect(first.inserted.clashes).toBe(m.clashes);
    expect(await count(dst, "SELECT count(*)::int AS n FROM sites")).toBe(m.sites + 1);
    expect(await count(dst, `SELECT count(*)::int AS n FROM pages WHERE site_id = ${own}`)).toBe(1);
    expect(await count(dst, "SELECT count(*)::int AS n FROM facts WHERE page_sha = 'ownsha'")).toBe(ownBefore);
    expect(await count(dst, `SELECT count(*)::int AS n FROM runs WHERE site_id = ${own}`)).toBe(1);
    const [site] = await dst.sql<{ id: number }>`SELECT id FROM sites WHERE domain = 'x.test'`;
    const [fromSrc] = await src.sql<{ id: number }>`SELECT id FROM sites WHERE domain = 'x.test'`;
    expect(site.id).not.toBe(fromSrc.id);
    // every pair points at facts of the same site in the target, and the clash keeps its pair
    expect(await count(dst, "SELECT count(*)::int AS n FROM clashes c JOIN pairs p ON p.id = c.pair_id JOIN facts f ON f.id = p.fact_a JOIN pages pg ON pg.id = f.page_id JOIN sites s ON s.id = pg.site_id WHERE s.domain = 'x.test'")).toBe(m.clashes);
    expect(JSON.stringify((await store.listClashes(dst, site.id)).map((c) => [c.verdict, c.handChecked, c.a.quote, c.b.quote]))).toBe(
      JSON.stringify((await store.listClashes(src, fromSrc.id)).map((c) => [c.verdict, c.handChecked, c.a.quote, c.b.quote])),
    );
    await dst.close();
  }, 60000);

  it("changes nothing when the same copy is sent again", async () => {
    const dst = await testDb();
    await ownRows(dst);
    const p = { ...(await payload(src)), fresh: true };
    await importRows(dst, { ...p, publish: true });
    const before = (await manifest(dst)).tables;
    const again = await importRows(dst, { ...p, publish: true });
    expect(Object.values(again.inserted).every((n) => n === 0)).toBe(true);
    expect((await manifest(dst)).tables).toEqual(before);
    await dst.close();
  }, 60000);

  it("takes the copy into a target that already holds the same edition under other ids, without a clash and without doubling rows", async () => {
    const dst = await testDb();
    await ownRows(dst);
    const d2 = await filled();
    const p2 = await payload(d2);
    await d2.close();
    // the target's copy was read on its own, so its ids differ from the source's and its hand check is its own
    await importRows(dst, { ...p2, source: "other", fresh: true, publish: true });
    const before = (await manifest(dst)).tables;
    const r = await importRows(dst, { ...(await payload(src)), fresh: true, publish: true });
    // the edition itself is not doubled; only the history of the other database (runs, scans, calls) comes in as its own rows
    for (const t of ["sites", "pages", "snippets", "facts", "pairs", "votes", "clashes", "hand_checks"]) {
      expect(r.inserted[t] ?? 0, t).toBe(0);
      expect((await manifest(dst)).tables[t], t).toBe(before[t]);
    }
    await dst.close();
  }, 90000);

  it("keeps the target's own hand check when the edition carries a different one for the same pair", async () => {
    const dst = await filled();
    await ownRows(dst);
    const [mine] = await store.listClashes(dst, 1);
    await store.handCheck(dst, mine.id, { action: "not_clash", note: "ruled out here" });
    const p = { ...(await payload(src)), fresh: true };
    expect(p.tables.hand_checks.length).toBe(0);
    await importRows(dst, { ...p, publish: true });
    const [after] = await store.listClashes(dst, 1);
    expect(after).toMatchObject({ verdict: "grey", checkedNotClash: true, checkNote: "ruled out here" });
    await dst.close();
  }, 60000);

  it("puts the target's own check back on a clash that arrives without it", async () => {
    const dst = await filled();
    const [mine] = await store.listClashes(dst, 1);
    await store.handCheck(dst, mine.id, { action: "not_clash", note: "mine" });
    await dst.sql`DELETE FROM clashes`;
    const p = { ...(await payload(src)), fresh: true };
    await importRows(dst, { ...p, publish: true });
    const [after] = await store.listClashes(dst, 1);
    expect(after).toMatchObject({ verdict: "grey", checkedNotClash: true, checkNote: "mine" });
    await dst.close();
  }, 60000);

  it("keeps hand checks of the same pair under different ids as one check", async () => {
    const dst = await filled();
    const [c] = await store.listClashes(dst, 1);
    await store.handCheck(dst, c.id, { action: "confirm" });
    await dst.sql`UPDATE hand_checks SET id = id + 500`;
    const sc = await store.listClashes(src, 1);
    await store.handCheck(src, sc[0].id, { action: "confirm" });
    await importRows(dst, { ...(await payload(src)), fresh: true, publish: true });
    expect(await count(dst, "SELECT count(*)::int AS n FROM hand_checks")).toBe(1);
    await dst.sql`DELETE FROM hand_checks`;
    await src.sql`DELETE FROM hand_checks`;
    await src.sql`UPDATE clashes SET hand_checked = FALSE, hand_checked_at = NULL`;
    await dst.close();
  }, 60000);

  it("a target that read the same pages with the facts in the opposite id order ends with one clash per contradiction after a copy and its own pairing and jury", async () => {
    const dst = await testDb();
    const crawl = await runCrawl(dst, { baseUrl: "https://x.test", census: true, cap: 60, userAgent: "ua", fetchImpl: fakeFetch, sleep: async () => undefined, delayMs: 0 });
    await runExtract(dst, { siteId: crawl.siteId, model: "claude-haiku-5-5", call: fakeModel, budgetUsd: 1, sleep: async () => undefined });
    // the same facts, written again with the highest id first
    await dst.sql`CREATE TEMP TABLE keep AS SELECT * FROM facts`;
    await dst.sql`DELETE FROM facts`;
    await dst.sql`INSERT INTO facts (page_id, page_sha, subject, attribute, scope, value_num, unit, value_norm, unit_norm, quote, quote_offset, model, value_text, value_hi, value_norm_hi, qualifier, dimension, snippet_hash)
      SELECT page_id, page_sha, subject, attribute, scope, value_num, unit, value_norm, unit_norm, quote, quote_offset, model, value_text, value_hi, value_norm_hi, qualifier, dimension, snippet_hash FROM keep ORDER BY id DESC`;
    await importRows(dst, { ...(await payload(src)), fresh: true, publish: true });
    const bad = await count(dst, "SELECT count(*)::int AS n FROM pairs WHERE fact_a >= fact_b");
    expect(bad).toBe(0);
    const before = await count(dst, "SELECT count(*)::int AS n FROM pairs");
    await runPair(dst, crawl.siteId, "claude-haiku-5-5");
    expect(await count(dst, "SELECT count(*)::int AS n FROM pairs")).toBe(before);
    const yes = JSON.stringify({ same_fact: true, same_scope: true, conflict: true, reason: "Same plan and same retention." });
    await runJury(dst, crawl.siteId, "claude-haiku-5-5", { members: JURY_MEMBERS, call: async (_m, system) => ({ ok: true, text: system.startsWith("You compare") ? yes : '{"sentence":"x"}', tokensIn: 1, tokensOut: 1, ms: 1 }), budgetUsd: 1, sleep: async () => undefined, rejudge: false });
    const m = (await manifest(src)).tables;
    expect(await count(dst, "SELECT count(*)::int AS n FROM clashes")).toBe(m.clashes);
    expect(await count(dst, "SELECT count(*)::int AS n FROM pairs")).toBe(m.pairs);
    await dst.close();
  }, 120000);

  it("refuses a request with more rows than the limit", async () => {
    const dst = await testDb();
    const p = await payload(src);
    p.tables.model_cache = Array.from({ length: 1001 }, () => ({}));
    await expect(importRows(dst, p)).rejects.toMatchObject({ status: 413 });
    await dst.close();
  }, 60000);
});

describe("scripts/copy-edition.ts", () => {
  it("copies in several requests, and --resume continues from where a failed request left off", async () => {
    const src = await filled();
    const dst = await testDb();
    const a = await serve(src);
    const b = await serve(dst, { failImportAt: 2 });
    const first = await script(a.url, b.url, []);
    expect(first.code).toBe(3);
    expect(first.out).toContain("The copy stopped");
    expect(first.out).toContain("--resume");
    expect(b.imports()).toBe(2);
    const partial = (await manifest(dst)).tables;
    expect(Object.values(partial).some((n) => n > 0)).toBe(true);
    const second = await script(a.url, b.url, ["--resume"]);
    expect(second.out).toContain("Resuming at");
    expect(second.code).toBe(0);
    expect((await manifest(dst)).tables).toEqual((await manifest(src)).tables);
    // a plain re-run is a no-op
    const third = await script(a.url, b.url, []);
    expect(third.code).toBe(0);
    expect(third.out).toMatch(/clashes\s+0 new/);
    expect((await manifest(dst)).tables).toEqual((await manifest(src)).tables);
    for (const s of [a.server, b.server]) s.close();
    await src.close();
    await dst.close();
  }, 120000);

  it("prints row counts for both sides and writes nothing on --dry-run", async () => {
    const src = await filled();
    const dst = await testDb();
    const a = await serve(src);
    const b = await serve(dst);
    const r = await script(a.url, b.url, ["--dry-run"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Source");
    expect(r.out).toContain("Target");
    expect(b.imports()).toBe(0);
    expect(Object.values((await manifest(dst)).tables).every((n) => n === 0)).toBe(true);
    a.server.close();
    b.server.close();
    await src.close();
    await dst.close();
  }, 60000);
});

describe("an export from before checks had their own table", () => {
  it("records the hand checks on the clash rows in hand_checks after the import", async () => {
    const src = await filled();
    const [c] = await store.listClashes(src, 1);
    await store.handCheck(src, c.id, { action: "confirm" });
    const tables: Record<string, Record<string, unknown>[]> = {};
    for (const t of TABLES) if (t.name !== "hand_checks") tables[t.name] = await exportRows(src, t.name, 0, 5000);
    const dst = await testDb();
    await importRows(dst, { source: "old", tables, publish: true });
    const rows = await dst.sql<{ kind: string }>`SELECT kind FROM hand_checks`;
    expect(rows).toEqual([{ kind: "confirm" }]);
    await src.close();
    await dst.close();
  }, 60000);
});

describe("hand check conflicts travel with an edition", () => {
  it("are exported, imported by what they are, and not doubled by a second copy", async () => {
    const src = await filled();
    const [site] = await src.sql<{ id: number }>`SELECT id FROM sites LIMIT 1`;
    await src.sql`INSERT INTO hand_check_conflicts (site_id, pair_key, note, kind, old_key) VALUES (${site.id}, 'k', 'n', 'confirm', 'o')`;
    expect(TABLES.map((t) => t.name)).toContain("hand_check_conflicts");
    const dst = await testDb();
    await importRows(dst, { ...(await payload(src)), fresh: true, publish: true });
    await importRows(dst, { ...(await payload(src)), fresh: true, publish: true });
    expect(await count(dst, "SELECT count(*)::int AS n FROM hand_check_conflicts")).toBe(1);
    await src.close();
    await dst.close();
  }, 60000);
});

describe("a half-finished copy shows nothing new", () => {
  const visible = async (d: Db) => (await engineStatus(d)).sites.map((s) => s.domain);
  it("keeps a new edition off the public numbers until the last request publishes it", async () => {
    const src = await filled();
    const dst = await testDb();
    const p = await payload(src);
    // first request: every table except the last one
    await importRows(dst, { source: "src", fresh: true, tables: { ...p.tables, scans: [], runs: [], model_calls: [], model_cache: [], featured: [] } });
    expect(await visible(dst)).toEqual([]);
    expect(await getCensusNumbers(dst)).toEqual({ sites: 0, pagesRead: 0, facts: 0, pairs: 0 });
    expect(await getLandingCard(dst)).toBeNull();
    const [row] = await dst.sql<{ domain: string; published_at: string | null }>`SELECT domain, published_at FROM sites`;
    expect(row.published_at).toBeNull();
    await importRows(dst, { source: "src", publish: true, tables: {} });
    expect(await visible(dst)).toEqual(["x.test"]);
    expect((await getCensusNumbers(dst)).facts).toBeGreaterThan(0);
    await src.close();
    await dst.close();
  }, 60000);

  it("never hides what the target already showed: a copy that stops after one request leaves the card, census and status as they were", async () => {
    const src = await filled();
    const dst = await filled();
    const before = JSON.stringify([await visible(dst), await getCensusNumbers(dst), await getLandingCard(dst)]);
    const siteId = (await dst.sql<{ id: number }>`SELECT id FROM sites`)[0].id;
    const clashesBefore = (await listClashes(dst, siteId)).length;
    const p = await payload(src);
    await importRows(dst, { source: "src", fresh: true, tables: { sites: p.tables.sites, pages: p.tables.pages, facts: p.tables.facts } });
    expect(JSON.stringify([await visible(dst), await getCensusNumbers(dst), await getLandingCard(dst)])).toBe(before);
    expect((await listClashes(dst, siteId)).length).toBe(clashesBefore);
    await importRows(dst, { source: "src", publish: true, tables: {} });
    expect(await visible(dst)).toEqual(["x.test"]);
    await src.close();
    await dst.close();
  }, 60000);

  it("does not bring the source's landing reads, so the target's refresh schedule reads only its own runs", async () => {
    const src = await filled();
    await src.sql`INSERT INTO runs (stage, census, started, ended, stats) VALUES ('landing', FALSE, NOW(), NOW(), '{"found":true}'::jsonb)`;
    const dst = await testDb();
    expect(await landingDue(dst)).toBe(true);
    await importRows(dst, { ...(await payload(src)), fresh: true, publish: true });
    expect(await count(dst, "SELECT count(*)::int AS n FROM runs WHERE stage = 'landing'")).toBe(0);
    expect(await landingDue(dst)).toBe(true);
    await src.close();
    await dst.close();
  }, 60000);

  it("the script publishes only in its last request: a copy that stops part way leaves nothing visible, and --resume publishes", async () => {
    const src = await filled();
    const dst = await testDb();
    const a = await serve(src);
    const b = await serve(dst, { failImportAt: 3 });
    const first = await script(a.url, b.url, []);
    expect(first.code).toBe(3);
    expect(await visible(dst)).toEqual([]);
    const second = await script(a.url, b.url, ["--resume"]);
    expect(second.code).toBe(0);
    expect(await visible(dst)).toEqual(["x.test"]);
    for (const s of [a.server, b.server]) s.close();
    await src.close();
    await dst.close();
  }, 120000);
});

const visible = async (d: Db) => (await engineStatus(d)).sites.map((s) => s.domain);

describe("a copy never blanks or changes a public page until it is published", () => {
  const surfaces = async (d: Db, siteId: number) =>
    JSON.stringify([await visible(d), await getCensusNumbers(d), await getLandingCard(d), (await listClashes(d, siteId)).map((c) => c.id), await store.lastScan(d, siteId)]);

  /** A target that already shows x.test with its own pages, and a source that has the whole edition. */
  async function showingTarget() {
    const src = await filled();
    const dst = await testDb();
    const [site] = await dst.sql<{ id: number }>`INSERT INTO sites (domain, source, base_url) VALUES ('x.test', 'llms', 'https://x.test') RETURNING id`;
    await dst.sql`INSERT INTO pages (site_id, url, status, sha256, title, snippet_count) VALUES (${site.id}, 'https://x.test/own', 'read', 'ownsha', 'Own', 1)`;
    return { src, dst, siteId: site.id };
  }
  const tablesUpTo = (p: Awaited<ReturnType<typeof payload>>, names: string[]) => Object.fromEntries(names.map((n) => [n, p.tables[n]]));

  it("copy dies after the first request: the card, census, status, clashes and scan are exactly as before, then --resume publishes", async () => {
    const { src, dst, siteId } = await showingTarget();
    const before = await surfaces(dst, siteId);
    const p = await payload(src);
    await importRows(dst, { source: "src", fresh: true, tables: tablesUpTo(p, ["sites", "pages", "facts", "pairs", "clashes", "scans", "runs"]) });
    expect(await surfaces(dst, siteId)).toBe(before);
    expect((await dst.sql<{ n: number }>`SELECT count(*)::int AS n FROM clashes WHERE import_batch IS NOT NULL`)[0].n).toBeGreaterThan(0);
    // the first request died; the next one carries on in the same batch and its last request publishes
    await importRows(dst, { source: "src", publish: true, tables: tablesUpTo(p, ["votes", "fixes"]) });
    expect(await surfaces(dst, siteId)).not.toBe(before);
    expect((await listClashes(dst, siteId)).length).toBe((await listClashes(src, (await src.sql<{ id: number }>`SELECT id FROM sites`)[0].id)).length);
    expect((await dst.sql<{ n: number }>`SELECT count(*)::int AS n FROM clashes WHERE import_batch IS NOT NULL`)[0].n).toBe(0);
    await src.close();
    await dst.close();
  }, 90000);

  it("two copies into one site cannot interleave: the second is refused until the first is published, and a quiet one expires after 30 minutes", async () => {
    const { src, dst, siteId } = await showingTarget();
    const p = await payload(src);
    await importRows(dst, { source: "one", fresh: true, tables: tablesUpTo(p, ["sites", "pages"]) });
    await expect(importRows(dst, { source: "two", fresh: true, tables: tablesUpTo(p, ["sites", "pages"]) })).rejects.toMatchObject({ status: 409 });
    await expect(importRows(dst, { source: "one", fresh: true, tables: tablesUpTo(p, ["sites"]) })).rejects.toMatchObject({ status: 409 });
    // the first goes quiet for 31 minutes
    await dst.sql`UPDATE import_batches SET last_seen = NOW() - INTERVAL '31 minutes' WHERE source = 'one'`;
    await importRows(dst, { source: "two", fresh: true, tables: tablesUpTo(p, ["sites", "pages"]) });
    expect((await dst.sql<{ n: number }>`SELECT count(*)::int AS n FROM import_locks`)[0].n).toBe(1);
    const batches = await listBatches(dst);
    expect(batches.find((b) => b.source === "one")).toMatchObject({ state: "abandoned", rows: 0 });
    expect(batches.filter((b) => b.state === "open").map((b) => b.source)).toEqual(["two"]);
    // rows the quiet copy brought in are gone, rows the target had are not
    expect((await dst.sql<{ n: number }>`SELECT count(*)::int AS n FROM pages WHERE url = 'https://x.test/own'`)[0].n).toBe(1);
    await importRows(dst, { source: "two", publish: true, tables: {} });
    await importRows(dst, { source: "one", fresh: true, tables: tablesUpTo(p, ["sites"]) });
    expect(siteId).toBeGreaterThan(0);
    await src.close();
    await dst.close();
  }, 90000);

  it("abandoning a batch removes only what it brought in and frees its sites", async () => {
    const { src, dst, siteId } = await showingTarget();
    const before = await surfaces(dst, siteId);
    const p = await payload(src);
    await importRows(dst, { source: "src", fresh: true, tables: tablesUpTo(p, ["sites", "pages", "facts", "pairs", "clashes"]) });
    const [b] = await listBatches(dst);
    expect(b.rows).toBeGreaterThan(0);
    expect(await abandonBatch(dst, b.id)).toBe(true);
    expect(await abandonBatch(dst, b.id)).toBe(false);
    expect((await listBatches(dst))[0]).toMatchObject({ state: "abandoned", rows: 0 });
    expect(await surfaces(dst, siteId)).toBe(before);
    expect((await dst.sql<{ n: number }>`SELECT count(*)::int AS n FROM facts`)[0].n).toBe(0);
    expect((await dst.sql<{ n: number }>`SELECT count(*)::int AS n FROM import_locks`)[0].n).toBe(0);
    await src.close();
    await dst.close();
  }, 90000);

  it("a source that holds an unpublished batch does not export it", async () => {
    const { src, dst } = await showingTarget();
    const p = await payload(src);
    await importRows(dst, { source: "src", fresh: true, tables: tablesUpTo(p, ["sites", "pages", "facts"]) });
    expect((await exportRows(dst, "facts", 0, 1000)).length).toBe(0);
    await importRows(dst, { source: "src", publish: true, tables: {} });
    expect((await exportRows(dst, "facts", 0, 1000)).length).toBeGreaterThan(0);
    await src.close();
    await dst.close();
  }, 90000);
});

describe("a pair that swaps its facts in a copy swaps the side its fix rewords", () => {
  it("shows the fix under the same page as in the source, for every clash, when the target numbered its facts the other way round", async () => {
    const src = await filled();
    const dst = await testDb();
    const crawl = await runCrawl(dst, { baseUrl: "https://x.test", census: true, cap: 60, userAgent: "ua", fetchImpl: fakeFetch, sleep: async () => undefined, delayMs: 0 });
    await runExtract(dst, { siteId: crawl.siteId, model: "claude-haiku-5-5", call: fakeModel, budgetUsd: 1, sleep: async () => undefined });
    await dst.sql`CREATE TEMP TABLE keep AS SELECT * FROM facts`;
    await dst.sql`DELETE FROM facts`;
    await dst.sql`INSERT INTO facts (page_id, page_sha, subject, attribute, scope, value_num, unit, value_norm, unit_norm, quote, quote_offset, model, value_text, value_hi, value_norm_hi, qualifier, dimension, snippet_hash)
      SELECT page_id, page_sha, subject, attribute, scope, value_num, unit, value_norm, unit_norm, quote, quote_offset, model, value_text, value_hi, value_norm_hi, qualifier, dimension, snippet_hash FROM keep ORDER BY id DESC`;
    await importRows(dst, { ...(await payload(src)), fresh: true, publish: true });
    const fixUrl = (c: Awaited<ReturnType<typeof listClashes>>[number]) => `${[c.a.quote, c.b.quote].sort().join("||")} -> ${(c.fixSide === "a" ? c.a : c.b).url}`;
    const srcSite = (await src.sql<{ id: number }>`SELECT id FROM sites`)[0].id;
    const dstSite = (await dst.sql<{ id: number }>`SELECT id FROM sites`)[0].id;
    const fromSrc = (await listClashes(src, srcSite)).filter((c) => c.fixSide).map(fixUrl).sort();
    const fromDst = (await listClashes(dst, dstSite)).filter((c) => c.fixSide).map(fixUrl).sort();
    expect(fromSrc.length).toBeGreaterThan(0);
    // pairs that arrived turned round are the point of this test
    expect((await dst.sql<{ n: number }>`SELECT count(*)::int AS n FROM import_map WHERE tbl = 'pairs' AND flipped`)[0].n).toBeGreaterThan(0);
    expect(fromDst).toEqual(fromSrc);
    await src.close();
    await dst.close();
  }, 120000);
});

describe("a page the target already has, read as another version in the copy", () => {
  /** A target with the same edition, except that one page was read as another version, at the given time. */
  async function otherVersion(when: "older" | "newer") {
    const src = await filled();
    const dst = await filled();
    const [pg] = await src.sql<{ url: string; sha256: string }>`SELECT p.url, p.sha256 FROM pages p WHERE EXISTS (SELECT 1 FROM facts f WHERE f.page_id = p.id AND f.page_sha = p.sha256) AND EXISTS (SELECT 1 FROM snippets s WHERE s.page_id = p.id) ORDER BY p.id LIMIT 1`;
    const [t] = await dst.sql<{ id: number }>`SELECT id FROM pages WHERE url = ${pg.url}`;
    await dst.sql`UPDATE facts SET page_sha = 'other-version' WHERE page_id = ${t.id}`;
    await dst.sql`UPDATE snippets SET page_sha = 'other-version' WHERE page_id = ${t.id}`;
    await dst.sql`UPDATE pages SET sha256 = 'other-version', fetched_at = ${when === "older" ? "2020-01-01T00:00:00Z" : "2099-01-01T00:00:00Z"}::timestamptz WHERE id = ${t.id}`;
    return { src, dst, url: pg.url, sha: pg.sha256, pageId: t.id };
  }

  it("when the copy is newer, facts, snippets and page agree after publish, and nothing changes before it", async () => {
    const { src, dst, url, sha, pageId } = await otherVersion("older");
    const siteId = (await dst.sql<{ id: number }>`SELECT id FROM sites`)[0].id;
    const p = await payload(src);
    await importRows(dst, { source: "src", fresh: true, tables: p.tables });
    const [mid] = await dst.sql<{ sha256: string }>`SELECT sha256 FROM pages WHERE id = ${pageId}`;
    expect(mid.sha256, "the page row keeps the target's version until publish").toBe("other-version");
    await importRows(dst, { source: "src", publish: true, tables: {} });
    const [after] = await dst.sql<{ sha256: string; n: number; s: number; old: number }>`
      SELECT p.sha256, (SELECT count(*)::int FROM facts f WHERE f.page_id = p.id AND f.page_sha = p.sha256) AS n,
             (SELECT count(*)::int FROM snippets s WHERE s.page_id = p.id AND s.page_sha = p.sha256) AS s,
             (SELECT count(*)::int FROM facts f WHERE f.page_id = p.id AND f.page_sha <> p.sha256) AS old
      FROM pages p WHERE p.id = ${pageId}`;
    expect(after.sha256).toBe(sha);
    expect(after.n).toBeGreaterThan(0);
    expect(after.s).toBeGreaterThan(0);
    expect(after.old).toBe(0);
    // the headline card still has its table header, and later pairing sees the page's facts
    const clashes = await listClashes(dst, siteId);
    expect(clashes.length).toBeGreaterThan(0);
    const srcSite = (await src.sql<{ id: number }>`SELECT id FROM sites`)[0].id;
    const headers = (l: typeof clashes) => JSON.stringify(l.map((c) => [`${c.a.quote}|${c.a.tableHeader}`, `${c.b.quote}|${c.b.tableHeader}`].sort()).sort());
    expect(headers(clashes)).toBe(headers(await listClashes(src, srcSite)));
    expect((await store.loadPairFacts(dst, siteId, MODEL_KEY("claude-haiku-5-5"))).some((f) => f.pageKey === url)).toBe(true);
    await src.close();
    await dst.close();
  }, 120000);

  it("when the target is newer, it keeps its version and the copy's facts for that page are reported as skipped", async () => {
    const { src, dst, sha, pageId } = await otherVersion("newer");
    const p = await payload(src);
    const r = await importRows(dst, { source: "src", fresh: true, publish: true, tables: p.tables });
    expect(r.skipped.facts).toBeGreaterThan(0);
    const [pg] = await dst.sql<{ sha256: string; n: number }>`SELECT sha256, (SELECT count(*)::int FROM facts f WHERE f.page_id = pages.id AND f.page_sha = ${sha}) AS n FROM pages WHERE id = ${pageId}`;
    expect(pg.sha256).toBe("other-version");
    expect(pg.n).toBe(0);
    await src.close();
    await dst.close();
  }, 120000);
});


describe("a copy that fails does not block a clean rerun, and a long copy keeps its lock", () => {
  it("a first request refused by the target leaves no batch and no lock, so the same copy can start again at once", async () => {
    const src = await filled();
    const dst = await testDb();
    const p = await payload(src);
    // pages with no site before them: refused with 422 after the batch was opened
    await expect(importRows(dst, { source: "src", fresh: true, tables: { pages: p.tables.pages } })).rejects.toMatchObject({ status: 422 });
    expect(await listBatches(dst)).toMatchObject([{ state: "abandoned", rows: 0 }]);
    expect((await dst.sql<{ n: number }>`SELECT count(*)::int AS n FROM import_locks`)[0].n).toBe(0);
    await importRows(dst, { ...p, source: "src", fresh: true, publish: true });
    expect((await engineStatus(dst)).sites.map((s) => s.domain)).toEqual(["x.test"]);
    await src.close();
    await dst.close();
  }, 90000);

  it("a fresh copy takes over an open batch that holds nothing, but not one that holds rows", async () => {
    const src = await filled();
    const dst = await testDb();
    const p = await payload(src);
    await importRows(dst, { source: "src", fresh: true, tables: {} });
    await importRows(dst, { source: "src", fresh: true, tables: { sites: p.tables.sites } });
    await expect(importRows(dst, { source: "src", fresh: true, tables: { sites: p.tables.sites } })).rejects.toMatchObject({ status: 409 });
    await src.close();
    await dst.close();
  }, 90000);

  it("every request of a batch renews its lock, so a copy that takes hours keeps its sites", async () => {
    const src = await filled();
    const dst = await testDb();
    const p = await payload(src);
    await importRows(dst, { source: "src", fresh: true, tables: { sites: p.tables.sites, pages: p.tables.pages } });
    await dst.sql`UPDATE import_locks SET since = NOW() - INTERVAL '29 minutes'`;
    await dst.sql`UPDATE import_batches SET last_seen = NOW() - INTERVAL '29 minutes'`;
    await importRows(dst, { source: "src", tables: { facts: p.tables.facts } });
    const [l] = await dst.sql<{ age: number }>`SELECT extract(epoch from NOW() - since)::int AS age FROM import_locks`;
    expect(l.age).toBeLessThan(60);
    await expect(importRows(dst, { source: "two", fresh: true, tables: { sites: p.tables.sites } })).rejects.toMatchObject({ status: 409 });
    await src.close();
    await dst.close();
  }, 90000);

  it("the script remembers where it got to on the target, so --resume needs no file from the machine that started it", async () => {
    const src = await filled();
    const dst = await testDb();
    const a = await serve(src);
    const b = await serve(dst, { failImportAt: 2 });
    const first = await script(a.url, b.url, []);
    expect(first.code).toBe(3);
    expect(first.out).toContain("--resume");
    const [batch] = await listBatches(dst);
    expect(batch).toMatchObject({ source: a.url, state: "open" });
    expect(batch.progress).toMatchObject({ table: expect.any(String) });
    // a second run without --resume is told exactly what to do, once, and exits
    const again = await script(a.url, b.url, []);
    expect(again.code).toBe(3);
    expect(again.out).toContain("--resume");
    const second = await script(a.url, b.url, ["--resume"]);
    expect(second.code).toBe(0);
    expect((await engineStatus(dst)).sites.map((s) => s.domain)).toEqual(["x.test"]);
    for (const s of [a.server, b.server]) s.close();
    await src.close();
    await dst.close();
  }, 120000);
});

describe("the landing card survives a copy whatever version of its pages the copy holds", () => {
  const slots = [["landing-a", "Free plan on-schedule backup retention", "3 days"], ["landing-b", "Free plan backup retention", "7 days"], ["round-c", "Free plan on-schedule backup retention", "3 days "]] as const;

  /** An edition whose first page also carries the landing card's three code facts, read at `sha` and `when`. */
  async function withLanding(sha: string, when: string, wording: (slot: string) => string = (s) => s) {
    const d = await filled();
    const [pg] = await d.sql<{ id: number }>`SELECT id FROM pages WHERE status = 'read' ORDER BY id LIMIT 1`;
    await d.sql`UPDATE facts SET page_sha = ${sha} WHERE page_id = ${pg.id}`;
    await d.sql`UPDATE snippets SET page_sha = ${sha} WHERE page_id = ${pg.id}`;
    await d.sql`UPDATE pages SET sha256 = ${sha}, fetched_at = ${when}::timestamptz WHERE id = ${pg.id}`;
    for (const [slot, attr, shown] of slots) {
      const quote = wording(`${shown.trim()} backup retention ${slot}`);
      const [f] = await d.sql<{ id: number }>`
        INSERT INTO facts (page_id, page_sha, subject, attribute, scope, value_num, unit, value_norm, unit_norm, quote, quote_offset, model, value_text, value_hi, value_norm_hi, qualifier, dimension)
        VALUES (${pg.id}, ${sha}, 'Netlify Database', ${attr}, 'Free plan', 3, 'days', 259200, 's', ${quote}, 0, 'code', ${shown.trim()}, 3, 259200, 'exact', 'time') RETURNING id`;
      await d.sql`INSERT INTO featured (slot, fact_id, shown) VALUES (${slot}, ${f.id}, ${shown})`;
    }
    return d;
  }
  const card = async (d: Db) => {
    const c = await getLandingCard(d);
    return c ? JSON.stringify([c.a.quote, c.b.quote, c.c?.quote ?? null]) : null;
  };
  const featuredCount = (d: Db) => count(d, "SELECT count(*)::int AS n FROM featured");

  it("copy and target read the same version: nothing about the card changes", async () => {
    const src = await withLanding("same", "2025-01-01T00:00:00Z");
    const dst = await withLanding("same", "2025-01-01T00:00:00Z");
    const before = await card(dst);
    expect(before).not.toBeNull();
    await importRows(dst, { ...(await payload(src)), fresh: true, publish: true });
    expect(await card(dst)).toBe(before);
    expect(await featuredCount(dst)).toBe(3);
    await src.close();
    await dst.close();
  }, 120000);

  it("the copy read an older version: the target keeps its page, card and facts", async () => {
    const src = await withLanding("older", "2020-01-01T00:00:00Z");
    const dst = await withLanding("newer", "2025-01-01T00:00:00Z");
    const before = await card(dst);
    const r = await importRows(dst, { ...(await payload(src)), fresh: true, publish: true });
    expect(r.skipped.facts).toBeGreaterThan(0);
    expect(await card(dst)).toBe(before);
    expect(await featuredCount(dst)).toBe(3);
    await src.close();
    await dst.close();
  }, 120000);

  it("the copy read a newer version with the same landing facts: the card is pointed at them and is never empty", async () => {
    const src = await withLanding("fresh", "2026-06-01T00:00:00Z");
    const dst = await withLanding("stale", "2025-01-01T00:00:00Z");
    const before = await card(dst);
    const result = await importRows(dst, { ...(await payload(src)), fresh: true, publish: true });
    expect(result.skipped.facts ?? 0).toBe(0);
    expect(await card(dst)).toBe(before);
    expect(await featuredCount(dst)).toBe(3);
    // the card stands on the new version's facts, and no fact of the old version is left on that page
    expect(await count(dst, "SELECT count(*)::int AS n FROM featured ft JOIN facts f ON f.id = ft.fact_id JOIN pages p ON p.id = f.page_id WHERE f.page_sha = p.sha256")).toBe(3);
    expect(await count(dst, "SELECT count(*)::int AS n FROM facts f JOIN pages p ON p.id = f.page_id WHERE f.page_sha <> p.sha256")).toBe(0);
    // a second copy of the same edition changes nothing
    const snap = async () => JSON.stringify([await card(dst), await dst.sql`SELECT count(*)::int AS n FROM facts`, await dst.sql`SELECT count(*)::int AS n FROM pairs`, await dst.sql`SELECT slot, fact_id FROM featured ORDER BY slot`]);
    const once = await snap();
    await importRows(dst, { ...(await payload(src)), fresh: true, publish: true });
    expect(await snap()).toBe(once);
    await src.close();
    await dst.close();
  }, 120000);

  it("the copy read a newer version that words the landing facts differently: the old facts and rows stay, the card is never empty", async () => {
    const src = await withLanding("fresh2", "2026-06-01T00:00:00Z", (q) => `${q} reworded`);
    const dst = await withLanding("stale2", "2025-01-01T00:00:00Z");
    const before = await card(dst);
    await importRows(dst, { ...(await payload(src)), fresh: true, publish: true });
    expect(await card(dst)).toBe(before);
    expect(await featuredCount(dst)).toBe(3);
    await src.close();
    await dst.close();
  }, 120000);

  it("the script run against such a target exits 0 and leaves the card", async () => {
    const src = await withLanding("fresh3", "2026-06-01T00:00:00Z");
    const dst = await withLanding("stale3", "2025-01-01T00:00:00Z");
    const before = await card(dst);
    const a = await serve(src);
    const b = await serve(dst);
    const r = await script(a.url, b.url, []);
    expect(r.code, r.out).toBe(0);
    expect(await card(dst)).toBe(before);
    for (const s of [a.server, b.server]) s.close();
    await src.close();
    await dst.close();
  }, 120000);

  it("what a copy brings is not in the cost until it is published, and is gone when it is abandoned", async () => {
    const src = await filled();
    const dst = await testDb();
    const p = await payload(src);
    expect(p.tables.model_calls.length).toBeGreaterThan(0);
    const cost = async () => JSON.stringify((await engineStatus(dst)).model);
    const empty = await cost();
    await importRows(dst, { source: "src", fresh: true, tables: { sites: p.tables.sites, pages: p.tables.pages, runs: p.tables.runs, model_calls: p.tables.model_calls } });
    expect(await count(dst, "SELECT count(*)::int AS n FROM model_calls WHERE import_batch IS NOT NULL")).toBeGreaterThan(0);
    expect(await cost()).toBe(empty);
    const [b] = await listBatches(dst);
    await abandonBatch(dst, b.id);
    expect(await count(dst, "SELECT count(*)::int AS n FROM model_calls")).toBe(0);
    await importRows(dst, { ...p, fresh: true, publish: true });
    expect(await cost()).not.toBe(empty);
    await src.close();
    await dst.close();
  }, 120000);
});


describe("a first request that fails after it wrote its rows", () => {
  it("leaves an open copy that --resume continues from the first table, with no loop and an exact message", async () => {
    const src = await filled();
    const dst = await testDb();
    const a = await serve(src);
    const b = await serve(dst, { failAfterWriteAt: 1 });
    const first = await script(a.url, b.url, []);
    expect(first.code).toBe(3);
    expect(first.out).toContain("kept the open copy");
    expect(first.out).toContain("--resume");
    expect(await listBatches(dst)).toMatchObject([{ state: "open", progress: null }]);
    // run again without --resume: refused, and told to resume (the open copy is this source's)
    const plain = await script(a.url, b.url, []);
    expect(plain.code).toBe(3);
    expect(plain.out).toContain("Run the same command with --resume to continue it");
    const resumed = await script(a.url, b.url, ["--resume"]);
    expect(resumed.code, resumed.out).toBe(0);
    expect((await engineStatus(dst)).sites.map((s) => s.domain)).toEqual(["x.test"]);
    expect(await listBatches(dst)).toMatchObject([{ state: "published" }]);
    for (const s of [a.server, b.server]) s.close();
    await src.close();
    await dst.close();
  }, 150000);

  it("a failure that wrote nothing says to rerun, and --resume with nothing open starts the copy", async () => {
    const src = await filled();
    const dst = await testDb();
    const a = await serve(src);
    const b = await serve(dst, { failImportAt: 1 });
    const first = await script(a.url, b.url, []);
    expect(first.code).toBe(3);
    expect(first.out).toContain("keeps nothing of this copy");
    expect(first.out).not.toContain("with --resume to continue");
    const resumed = await script(a.url, b.url, ["--resume"]);
    expect(resumed.code, resumed.out).toBe(0);
    for (const s of [a.server, b.server]) s.close();
    await src.close();
    await dst.close();
  }, 150000);
});

describe("an abandoned copy that was replacing a page", () => {
  it("removes the snippets it brought for the page and its staged version, lists its sites, and leaves reads on the page's own snippets", async () => {
    const src = await filled();
    const dst = await filled();
    const [pg] = await src.sql<{ url: string; sha256: string }>`SELECT p.url, p.sha256 FROM pages p WHERE EXISTS (SELECT 1 FROM snippets s WHERE s.page_id = p.id) ORDER BY p.id LIMIT 1`;
    const [t] = await dst.sql<{ id: number }>`SELECT id FROM pages WHERE url = ${pg.url}`;
    await dst.sql`UPDATE facts SET page_sha = 'mine' WHERE page_id = ${t.id}`;
    await dst.sql`UPDATE snippets SET page_sha = 'mine' WHERE page_id = ${t.id}`;
    await dst.sql`UPDATE pages SET sha256 = 'mine', fetched_at = '2020-01-01'::timestamptz WHERE id = ${t.id}`;
    const own = JSON.stringify((await store.loadSnippets(dst, t.id)).map((s) => s.hash));
    const p = await payload(src);
    await importRows(dst, { source: "src", fresh: true, tables: { sites: p.tables.sites, pages: p.tables.pages, snippets: p.tables.snippets } });
    const [open] = await listBatches(dst);
    expect(open.sites).toEqual(["x.test"]);
    expect(await count(dst, `SELECT count(*)::int AS n FROM snippets WHERE page_id = ${t.id} AND page_sha = '${pg.sha256}'`)).toBeGreaterThan(0);
    // a read of the page sees only the snippets of the version the page holds
    expect(JSON.stringify((await store.loadSnippets(dst, t.id)).map((s) => s.hash))).toBe(own);
    await abandonBatch(dst, open.id);
    expect(await count(dst, `SELECT count(*)::int AS n FROM snippets WHERE page_id = ${t.id} AND page_sha = '${pg.sha256}'`)).toBe(0);
    expect(await count(dst, "SELECT count(*)::int AS n FROM import_page_swaps")).toBe(0);
    expect(JSON.stringify((await store.loadSnippets(dst, t.id)).map((s) => s.hash))).toBe(own);
    await src.close();
    await dst.close();
  }, 120000);
});

describe("a second copy of the same edition changes nothing", () => {
  it("a check the target moved to a newer key is not added again under the source's older key", async () => {
    const src = await filled();
    const dst = await testDb();
    const [cl] = await src.sql<{ id: number }>`SELECT id FROM clashes ORDER BY id LIMIT 1`;
    await store.handCheck(src, cl.id, { action: "not_clash", note: "ruled out" });
    await importRows(dst, { ...(await payload(src)), fresh: true, publish: true });
    expect(await count(dst, "SELECT count(*)::int AS n FROM hand_checks")).toBe(1);
    // the target has since placed its facts by newer rules and moved the check to the key that now fits
    await dst.sql`UPDATE facts SET value_pos = value_pos + 1`;
    await dst.sql`
      UPDATE hand_checks SET pair_key = (
        SELECT hand_check_key(hand_check_side4(pa.url, fa.quote, fa.value_text, fa.value_pos, fa.value_occ, fa.unit_norm, fa.attribute, fa.scope), hand_check_side4(pb.url, fb.quote, fb.value_text, fb.value_pos, fb.value_occ, fb.unit_norm, fb.attribute, fb.scope))
        FROM pairs pr JOIN facts fa ON fa.id = pr.fact_a JOIN pages pa ON pa.id = fa.page_id JOIN facts fb ON fb.id = pr.fact_b JOIN pages pb ON pb.id = fb.page_id LIMIT 1)`;
    const snap = async () => JSON.stringify([await dst.sql`SELECT pair_key, kind, note FROM hand_checks ORDER BY id`, await dst.sql`SELECT count(*)::int AS n FROM facts`, await dst.sql`SELECT count(*)::int AS n FROM pairs`, await dst.sql`SELECT count(*)::int AS n FROM clashes`]);
    const once = await snap();
    await importRows(dst, { ...(await payload(src)), fresh: true, publish: true });
    expect(await snap()).toBe(once);
    await src.close();
    await dst.close();
  }, 120000);
});


describe("the script when the publishing answer is lost", () => {
  it("asks the target, says published, and exits 0", async () => {
    const src = await filled();
    const dst = await testDb();
    const a = await serve(src);
    const b = await serve(dst, { loseLastAnswer: true });
    const r = await script(a.url, b.url, []);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("reports the copy as published");
    expect(r.out).not.toContain("The copy stopped");
    expect(await listBatches(dst)).toMatchObject([{ state: "published" }]);
    for (const s of [a.server, b.server]) s.close();
    await src.close();
    await dst.close();
  }, 120000);
});


describe("abandoning a copy after a landing refresh adopted its staged version", () => {
  it("keeps the snippets of the version the page now holds", async () => {
    const src = await filled();
    const dst = await filled();
    const [pg] = await src.sql<{ url: string; sha256: string }>`SELECT p.url, p.sha256 FROM pages p WHERE EXISTS (SELECT 1 FROM snippets s WHERE s.page_id = p.id) ORDER BY p.id LIMIT 1`;
    const [t] = await dst.sql<{ id: number }>`SELECT id FROM pages WHERE url = ${pg.url}`;
    await dst.sql`UPDATE facts SET page_sha = 'mine' WHERE page_id = ${t.id}`;
    await dst.sql`UPDATE snippets SET page_sha = 'mine' WHERE page_id = ${t.id}`;
    await dst.sql`UPDATE pages SET sha256 = 'mine', fetched_at = '2020-01-01'::timestamptz WHERE id = ${t.id}`;
    const p = await payload(src);
    await importRows(dst, { source: "src", fresh: true, tables: { sites: p.tables.sites, pages: p.tables.pages, snippets: p.tables.snippets } });
    // a refresh read the page as the staged version before the copy was abandoned
    await dst.sql`UPDATE pages SET sha256 = ${pg.sha256}, fetched_at = NOW() WHERE id = ${t.id}`;
    const before = await count(dst, `SELECT count(*)::int AS n FROM snippets WHERE page_id = ${t.id} AND page_sha = '${pg.sha256}'`);
    expect(before).toBeGreaterThan(0);
    const [open] = await listBatches(dst);
    await abandonBatch(dst, open.id);
    expect(await count(dst, `SELECT count(*)::int AS n FROM snippets WHERE page_id = ${t.id} AND page_sha = '${pg.sha256}'`)).toBe(before);
    await src.close();
    await dst.close();
  }, 120000);
});

describe("the lost-answer check only counts this run's own batch", () => {
  it("an older published copy from the same source is not taken for this run's copy", async () => {
    const src = await filled();
    const dst = await testDb();
    const a = await serve(src);
    const ok = await serve(dst);
    expect((await script(a.url, ok.url, [])).code).toBe(0);
    ok.server.close();
    // a second run whose only request is the publishing one, which fails before the target does anything
    const b = await serve(dst, { failImportAt: 1 });
    const r = await script(a.url, b.url, [], { COPY_MAX_ROWS: "100000" });
    expect(r.code, r.out).toBe(3);
    expect(r.out).toContain("The copy stopped");
    expect(r.out).not.toContain("reports the copy as published");
    for (const s of [a.server, b.server]) s.close();
    await src.close();
    await dst.close();
  }, 150000);
});
