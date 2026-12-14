import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { testDb } from "./helpers/db.ts";
import { allowRequest, callerBucket, purgeRateLimits, RATE_KEEP_SECONDS } from "../src/lib/ratelimit.ts";

let db: Awaited<ReturnType<typeof testDb>>;
let failOpen = false;
vi.mock("../src/lib/db.ts", async (orig) => ({
  ...(await orig<typeof import("../src/lib/db.ts")>()),
  openDb: () => {
    if (failOpen) throw new Error("secret connection string postgres://user:pw@host/db");
    return db;
  },
}));

const { GET: statusGet } = await import("../src/pages/api/engine/status.ts");
const { POST: handCheckPost } = await import("../src/pages/api/engine/hand-check.ts");
const { GET: handChecksGet } = await import("../src/pages/api/engine/hand-checks.ts");
const { GET: batchesGet, POST: batchesPost } = await import("../src/pages/api/engine/import-batches.ts");
const { POST: repairPost } = await import("../src/pages/api/engine/repair.ts");
const { GET: exportGet } = await import("../src/pages/api/engine/export.ts");
const { POST: importPost } = await import("../src/pages/api/engine/import.ts");
const background = (await import("../netlify/functions/engine-run-background.mts")).default;
const healthDb = (await import("../netlify/functions/health-db.mts")).default;
const healthGateway = (await import("../netlify/functions/health-gateway.mts")).default;

const TOKEN = "test-token-123";
beforeAll(async () => {
  db = await testDb();
  process.env.PROBE_TOKEN = TOKEN;
  process.env.RATE_SALT = "route-test-salt";
  const [s] = await db.sql<{ id: number }>`INSERT INTO sites (domain, source, base_url) VALUES ('big.test', 'llms', 'https://big.test') RETURNING id`;
  const [p] = await db.sql<{ id: number }>`INSERT INTO pages (site_id, url, status, sha256, title) VALUES (${s.id}, 'https://big.test/a', 'read', 'sha', 'A') RETURNING id`;
  for (let i = 0; i < 130; i++) {
    const [fa] = await db.sql<{ id: number }>`INSERT INTO facts (page_id, page_sha, subject, attribute, quote, quote_offset, model, value_text, qualifier, dimension, unit_norm) VALUES (${p.id}, 'sha', 'S', ${"a" + i}, ${"q" + i}, ${i}, 'm', '1', 'exact', 'count', 'x') RETURNING id`;
    const [fb] = await db.sql<{ id: number }>`INSERT INTO facts (page_id, page_sha, subject, attribute, quote, quote_offset, model, value_text, qualifier, dimension, unit_norm) VALUES (${p.id}, 'sha', 'S', ${"b" + i}, ${"r" + i}, ${i}, 'm', '2', 'exact', 'count', 'x') RETURNING id`;
    await db.sql`INSERT INTO pairs (fact_a, fact_b, values_differ, kind, match_level, site_id) VALUES (${fa.id}, ${fb.id}, TRUE, 'differs', 'strict', ${s.id})`;
  }
}, 60000);
afterEach(() => {
  failOpen = false;
  process.env.PROBE_TOKEN = TOKEN;
});

const req = (path: string, headers: Record<string, string> = {}, init: RequestInit = {}) => new Request(`https://x.test${path}`, { headers, ...init });
const call = (h: (c: never) => Promise<Response> | Response, path: string, headers: Record<string, string> = {}, ip = "1.2.3.4", init: RequestInit = {}) =>
  h({ request: req(path, headers, init), url: new URL(`https://x.test${path}`), clientAddress: ip } as never);

describe("the request limiter", () => {
  it("never falls back to a constant salt: with no RATE_SALT nothing about the caller is stored", async () => {
    const t = 1_700_000_000_000;
    const a = callerBucket("r", "1.1.1.1", () => t, "");
    const b = callerBucket("r", "2.2.2.2", () => t, "");
    expect(a).toBe("r:shared");
    expect(b).toBe("r:shared");
    await allowRequest(db, a, 5, 60, () => t);
    const rows = await db.sql<{ bucket: string }>`SELECT bucket FROM rate_limits WHERE bucket LIKE 'r:%'`;
    expect(rows.every((r) => r.bucket === "r:shared")).toBe(true);
  });
  it("deletes the counts of finished windows when the hourly job runs, and only those", async () => {
    const t = 1_700_000_000_000;
    await db.sql`DELETE FROM rate_limits`;
    await allowRequest(db, "old:a", 5, 60, () => t - 3 * 3600_000);
    await allowRequest(db, "old:b", 5, 60, () => t - 2 * 3600_000);
    await allowRequest(db, "new:a", 5, 60, () => t - 600_000);
    expect(await purgeRateLimits(db, () => t)).toBe(2);
    expect((await db.sql<{ bucket: string }>`SELECT bucket FROM rate_limits`).map((r) => r.bucket)).toEqual(["new:a"]);
  });
  it("is called by the hourly function and the footer states the retention the code uses", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("netlify/functions/landing-refresh.mts", "utf8")).toContain("purgeRateLimits(db)");
    expect(readFileSync("src/pages/privacy.astro", "utf8")).toContain("deleted within two hours");
    expect(readFileSync("src/layouts/Base.astro", "utf8")).toContain("/privacy");
    expect(RATE_KEEP_SECONDS).toBe(3600);
    expect(readFileSync("netlify/database/migrations/0015_rate_limits_window_index.sql", "utf8")).toContain("ON rate_limits (window_start)");
  });
  it("allows up to the limit in a window and refuses after", async () => {
    const t = 1_700_000_000_000;
    const b = callerBucket("r", "9.9.9.9", () => t, "salt-1");
    const seen: boolean[] = [];
    for (let i = 0; i < 4; i++) seen.push(await allowRequest(db, b, 3, 60, () => t));
    expect(seen).toEqual([true, true, true, false]);
    expect(await allowRequest(db, b, 3, 60, () => t + 61_000)).toBe(true);
  });
  it("keeps callers apart and does not store the address", async () => {
    const t = 1_700_000_000_000;
    const b = (ip: string, at = t, salt = "salt-1") => callerBucket("r", ip, () => at, salt);
    expect(b("1.1.1.1")).not.toBe(b("2.2.2.2"));
    expect(b("1.1.1.1")).not.toContain("1.1.1.1");
    expect(b("1.1.1.1")).not.toBe(b("1.1.1.1", t + 86_400_000));
    expect(b("1.1.1.1")).not.toBe(b("1.1.1.1", t, "salt-2"));
    const rows = await db.sql<{ bucket: string }>`SELECT bucket FROM rate_limits`;
    expect(rows.some((r) => r.bucket.includes("9.9.9.9"))).toBe(false);
  });
});

describe("/api/engine/status", () => {
  it("lists a site's pairs at most 100 a page and says where the next page starts", async () => {
    const j = await (await call(statusGet as never, "/api/engine/status?site=big.test&pairs=1", {}, "10.0.0.1")).json();
    expect(j.pairs).toHaveLength(100);
    expect(j.next).toBe(100);
    const j2 = await (await call(statusGet as never, "/api/engine/status?site=big.test&pairs=1&offset=100", {}, "10.0.0.1")).json();
    expect(j2.pairs).toHaveLength(30);
    expect(j2.pairs[0].id).not.toBe(j.pairs[0].id);
    expect(j2.next).toBeNull();
  });
  it("caps a larger limit at 100", async () => {
    const j = await (await call(statusGet as never, "/api/engine/status?site=big.test&pairs=1&limit=5000", {}, "10.0.0.2")).json();
    expect(j.pairs).toHaveLength(100);
  });
  it("answers 429 after 60 requests a minute from one caller, and not to another caller", async () => {
    let last = 200;
    for (let i = 0; i < 62; i++) last = (await call(statusGet as never, "/api/engine/status", {}, "10.0.0.3")).status;
    expect(last).toBe(429);
    expect((await call(statusGet as never, "/api/engine/status", {}, "10.0.0.4")).status).toBe(200);
  });
  it("without RATE_SALT the route keeps one shared count and stores no per-caller hash", async () => {
    const salt = process.env.RATE_SALT;
    delete process.env.RATE_SALT;
    await db.sql`DELETE FROM rate_limits`;
    try {
      for (const ip of ["10.1.0.1", "10.1.0.2", "10.1.0.3"]) await call(statusGet as never, "/api/engine/status", {}, ip);
      const rows = await db.sql<{ bucket: string; hits: number }>`SELECT bucket, hits FROM rate_limits`;
      expect(rows).toEqual([{ bucket: "status:shared", hits: 3 }]);
    } finally {
      process.env.RATE_SALT = salt;
      await db.sql`DELETE FROM rate_limits`;
    }
  });
  it("keeps recordings and raw facts for the token only", async () => {
    expect((await call(statusGet as never, "/api/engine/status?recording=jury-x", {}, "10.0.0.5")).status).toBe(401);
    expect((await call(statusGet as never, "/api/engine/status?site=big.test&facts=a", {}, "10.0.0.5")).status).toBe(401);
    expect((await call(statusGet as never, "/api/engine/status?recording=jury-x", { "x-probe-token": TOKEN }, "10.0.0.5")).status).toBe(404);
    expect((await call(statusGet as never, "/api/engine/status?site=big.test&facts=a", { "x-probe-token": TOKEN }, "10.0.0.5")).status).toBe(200);
  });
  it("gives generic error text and leaves the detail out of the response", async () => {
    failOpen = true;
    const r = await call(statusGet as never, "/api/engine/status", {}, "10.0.0.6");
    const text = await r.text();
    expect(r.status).toBe(500);
    expect(text).not.toContain("secret");
    expect(text).not.toContain("postgres://");
  });
});

describe("admin routes and functions only answer the token", () => {
  it("hand-check, export and import refuse without the token, and with a wrong one", async () => {
    for (const headers of [{} as Record<string, string>, { "x-probe-token": "nope" }]) {
      expect((await call(handCheckPost as never, "/api/engine/hand-check", headers, "1.1.1.1", { method: "POST", body: "{}" })).status).toBe(401);
      expect((await call(exportGet as never, "/api/engine/export", headers)).status).toBe(401);
      expect((await call(importPost as never, "/api/engine/import", headers, "1.1.1.1", { method: "POST", body: "{}" })).status).toBe(401);
    }
  });
  it("the background run does no work on a wrong token", async () => {
    const before = await db.sql<{ n: number }>`SELECT count(*)::int AS n FROM runs`;
    const logs: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((m: string) => void logs.push(String(m)));
    await background(req("/api/engine/run", { "x-probe-token": "wrong" }, { method: "POST", body: JSON.stringify({ stage: "landing" }) }));
    await background(req("/api/engine/run", {}, { method: "POST", body: JSON.stringify({ stage: "landing" }) }));
    spy.mockRestore();
    expect(logs.filter((l) => l.includes("refused"))).toHaveLength(2);
    expect(await db.sql`SELECT count(*)::int AS n FROM runs`).toEqual(before);
  });
  it("health-db refuses without the token and does not list tables", async () => {
    const r = await healthDb(req("/api/health/db"));
    expect(r.status).toBe(401);
    expect(await r.text()).not.toContain("sites");
  });
  it("health-gateway gives only the configuration report without the token, and probes the jury's current models", async () => {
    const r = await healthGateway(req("/api/health/gateway", { "x-probe-token": "wrong" }));
    const j = await r.json();
    expect(j.results).toBeUndefined();
    const src = (await import("node:fs")).readFileSync("netlify/functions/health-gateway.mts", "utf8");
    expect(src).not.toContain("flash-lite");
    expect(src).toContain("JURY_MEMBERS");
  });
});

describe("/api/engine/hand-checks", () => {
  it("answers the engine token only, and lists the checks that were set aside", async () => {
    await db.sql`DELETE FROM hand_check_conflicts`;
    const [s] = await db.sql<{ id: number }>`SELECT id FROM sites WHERE domain = 'big.test'`;
    await db.sql`INSERT INTO hand_check_conflicts (site_id, pair_key, note, kind, old_key) VALUES (${s.id}, 'k', 'checked differently for the same pair', 'confirm', 'old')`;
    expect((await call(handChecksGet as never, "/api/engine/hand-checks?conflicts=1")).status).toBe(401);
    const r = await call(handChecksGet as never, "/api/engine/hand-checks?conflicts=1", { "x-probe-token": TOKEN });
    expect(r.status).toBe(200);
    const j = (await r.json()) as { conflicts: { domain: string; kind: string }[] };
    expect(j.conflicts).toMatchObject([{ domain: "big.test", kind: "confirm" }]);
    const n = (await (await call(handChecksGet as never, "/api/engine/hand-checks", { "x-probe-token": TOKEN })).json()) as { conflicts: number };
    expect(n.conflicts).toBe(1);
  });
});

describe("/api/engine/import-batches and /api/engine/repair", () => {
  const post = (h: never, path: string, body: unknown, headers: Record<string, string> = {}) => call(h, path, { "content-type": "application/json", ...headers }, "1.2.3.4", { method: "POST", body: JSON.stringify(body) });
  it("answer the engine token only", async () => {
    expect((await call(batchesGet as never, "/api/engine/import-batches")).status).toBe(401);
    expect((await post(batchesPost as never, "/api/engine/import-batches", { abandon: 1 })).status).toBe(401);
    expect((await post(repairPost as never, "/api/engine/repair", { what: "fix_sides" })).status).toBe(401);
  });
  it("list a copy that is running, abandon it, and refuse a request that names nothing", async () => {
    const [b] = await db.sql<{ id: number }>`INSERT INTO import_batches (source) VALUES ('route-test') RETURNING id`;
    const list = (await (await call(batchesGet as never, "/api/engine/import-batches", { "x-probe-token": TOKEN })).json()) as { batches: { id: number; state: string }[] };
    expect(list.batches.find((x) => x.id === b.id)).toMatchObject({ state: "open" });
    expect((await post(batchesPost as never, "/api/engine/import-batches", { abandon: "x" }, { "x-probe-token": TOKEN })).status).toBe(400);
    const done = (await (await post(batchesPost as never, "/api/engine/import-batches", { abandon: b.id }, { "x-probe-token": TOKEN })).json()) as { abandoned: boolean };
    expect(done.abandoned).toBe(true);
    const after = (await (await call(batchesGet as never, "/api/engine/import-batches", { "x-probe-token": TOKEN })).json()) as { batches: { id: number; state: string }[] };
    expect(after.batches.find((x) => x.id === b.id)).toMatchObject({ state: "abandoned" });
  });
  it("repair says how many fixes it corrected", async () => {
    const r = await post(repairPost as never, "/api/engine/repair", { what: "fix_sides" }, { "x-probe-token": TOKEN });
    expect(r.status).toBe(200);
    expect(((await r.json()) as { corrected: number }).corrected).toBeGreaterThanOrEqual(0);
    expect((await post(repairPost as never, "/api/engine/repair", { what: "other" }, { "x-probe-token": TOKEN })).status).toBe(400);
  });
});
