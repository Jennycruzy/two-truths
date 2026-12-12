import { createServer, type Server } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDb } from "./helpers/db.ts";
import { exportRows, importRows, manifest, TABLES, TransferError } from "../src/lib/transfer.ts";
import { runCrawl, runExtract, runPair, runJury } from "../src/lib/engine.ts";
import { JURY_MEMBERS } from "../src/core/jury.ts";
import * as store from "../src/lib/store.ts";
import { fakeFetch, fakeModel } from "./helpers/fakes.ts";

const run = promisify(execFile);
type Db = Awaited<ReturnType<typeof testDb>>;

/** A deployment's two routes over a database, as a local server. */
function serve(db: Db, opts: { failImportAt?: number } = {}): Promise<{ server: Server; url: string; imports: () => number }> {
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
      if (req.method === "POST" && url.pathname === "/api/engine/import") {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        imports++;
        if (opts.failImportAt === imports) return send(500, { ok: false, error: "the import failed" });
        return send(200, { ok: true, ...(await importRows(db, JSON.parse(Buffer.concat(chunks).toString()))) });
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

describe("import: ids that belong to different rows", () => {
  let src: Db;
  beforeAll(async () => {
    src = await filled();
  }, 60000);
  afterAll(async () => {
    await src.close();
  });
  const payload = async (d: Db) => {
    const tables: Record<string, Record<string, unknown>[]> = {};
    for (const t of TABLES) tables[t.name] = await exportRows(d, t.name, 0, 5000);
    return { newestScan: (await manifest(d)).newestScan, tables };
  };
  for (const [table, change] of [
    ["facts", "UPDATE facts SET quote = quote || ' x'"],
    ["pairs", "UPDATE pairs SET fact_a = fact_b, fact_b = fact_a"],
    ["votes", "UPDATE votes SET model = model || '-x'"],
    ["snippets", "UPDATE snippets SET idx = idx + 1000"],
  ] as const) {
    it(`refuses, naming ${table}, when the target's ${table} rows with the same ids are different rows`, async () => {
      const dst = await filled();
      await dst.sql(Object.assign([change], { raw: [change] }) as never);
      const p = await payload(src);
      // the target already has a newer-or-equal scan; make the export the newest so only the id check can refuse
      p.newestScan = new Date(Date.now() + 86_400_000).toISOString();
      await expect(importRows(dst, p)).rejects.toMatchObject({ status: 409, message: expect.stringContaining(table) });
      await dst.close();
    }, 60000);
  }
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
    expect(third.out).toMatch(/0 new\s+0 changed/);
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
    await importRows(dst, { newestScan: (await manifest(src)).newestScan, tables });
    const rows = await dst.sql<{ kind: string }>`SELECT kind FROM hand_checks`;
    expect(rows).toEqual([{ kind: "confirm" }]);
    await src.close();
    await dst.close();
  }, 60000);
});
