import { beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { testDb } from "./helpers/db.ts";
import { sweepStaleChecks } from "../src/lib/livecheck.ts";
import { guardPost, sameSiteOrigin } from "../src/lib/request-guard.ts";
import { literalRefusal, pinnedFetch } from "../src/lib/pinned-fetch.ts";
import { callerBucket } from "../src/lib/ratelimit.ts";

let db: Awaited<ReturnType<typeof testDb>>;
vi.mock("../src/lib/db.ts", async (orig) => ({ ...(await orig<typeof import("../src/lib/db.ts")>()), openDb: () => db }));
const { POST: answerPost } = await import("../src/pages/api/play/answer.ts");
beforeAll(async () => { db = await testDb(); }, 60000);

describe("the sweep and orphaned sites", () => {
  it("removes an unpublished site that no check owns any more, but not one with a running or just-finished check, or a published one", async () => {
    const d = await testDb();
    const t = Date.parse("2026-12-13T10:00:00Z");
    const site = (domain: string, published: boolean, extra = "") => d.sql`INSERT INTO sites (domain, source, base_url, published_at) VALUES (${domain}, 'sitemap', ${"https://" + domain}, ${published ? new Date(t).toISOString() : null})`;
    await site("orphan.example.com", false);
    await site("failed-long-ago.example.com", false);
    await site("running.example.com", false);
    await site("just-failed.example.com", false);
    await site("published.example.com", true);
    await d.sql`INSERT INTO live_checks (domain, base_url, status, created_at, finished_at) VALUES ('failed-long-ago.example.com', 'x', 'failed', ${new Date(t - 3600_000).toISOString()}, ${new Date(t - 3500_000).toISOString()})`;
    await d.sql`INSERT INTO live_checks (domain, base_url, status, created_at) VALUES ('running.example.com', 'x', 'running', ${new Date(t - 60_000).toISOString()})`;
    await d.sql`INSERT INTO live_checks (domain, base_url, status, created_at, finished_at) VALUES ('just-failed.example.com', 'x', 'failed', ${new Date(t - 120_000).toISOString()}, ${new Date(t - 60_000).toISOString()})`;
    const out = await sweepStaleChecks(d, () => t);
    expect(out.sitesRemoved).toBe(2);
    const left = (await d.sql<{ domain: string }>`SELECT domain FROM sites ORDER BY domain`).map((s) => s.domain);
    expect(left).toEqual(["just-failed.example.com", "published.example.com", "running.example.com"]);
    await d.close();
  }, 60000);
});

describe("the origin must be the site's own, in full", () => {
  const site = new URL("https://app.example.com/api/live/start");
  const req = (origin: string, host?: string) => new Request(site, { method: "POST", headers: { origin, "content-type": "application/json", ...(host ? { host } : {}) }, body: "{}" });
  it("accepts the same scheme, host and port only", () => {
    expect(sameSiteOrigin(req("https://app.example.com"), site, {})).toBe(true);
    expect(sameSiteOrigin(req("http://app.example.com"), site, {})).toBe(false);
    expect(sameSiteOrigin(req("https://app.example.com:8443"), site, {})).toBe(false);
    expect(sameSiteOrigin(req("https://evil.example.com", "evil.example.com"), site, {})).toBe(false);
    expect(guardPost(req("http://app.example.com"), site, true, {})?.status).toBe(403);
    expect(guardPost(req("https://app.example.com"), site, true, {})).toBeNull();
  });
  it("takes the deploy's own address from the Netlify settings and does not trust the Host header", () => {
    const env = { URL: "https://twotruths.example", DEPLOY_PRIME_URL: "https://deploy-preview-5--twotruths.example", DEPLOY_URL: "https://abc123--twotruths.example" };
    expect(sameSiteOrigin(req("https://deploy-preview-5--twotruths.example"), site, env)).toBe(true);
    expect(sameSiteOrigin(req("https://abc123--twotruths.example"), site, env)).toBe(true);
    expect(sameSiteOrigin(req("http://twotruths.example"), site, env)).toBe(false);
    expect(sameSiteOrigin(req("https://other.example", "other.example"), site, env)).toBe(false);
  });
});

describe("the pinned fetch and IP literals", () => {
  it("refuses a private address written as numbers before anything connects", async () => {
    expect(literalRefusal("http://127.0.0.1/admin")).toBe("private address");
    expect(literalRefusal("http://[::1]/admin")).toBe("private address");
    expect(literalRefusal("https://10.0.0.5:8080/")).toBe("private address");
    expect(literalRefusal("http://[::ffff:192.168.1.1]/")).toBe("private address");
    expect(literalRefusal("https://93.184.216.34/")).toBeNull();
    expect(literalRefusal("https://docs.example.com/")).toBeNull();
    await expect(pinnedFetch("http://127.0.0.1:1/")).rejects.toThrow("private address");
    await expect(pinnedFetch("http://[::1]:1/")).rejects.toThrow("private address");
    await expect(pinnedFetch(new Request("http://127.0.0.1:1/"))).rejects.toThrow("private address");
  });
});

describe("the live check visitor key", () => {
  it("does not change at midnight", () => {
    expect(readFileSync("src/pages/api/live/start.ts", "utf8")).toContain("{ stable: true }");
    const night = (iso: string) => callerBucket("live", "203.0.113.9", () => Date.parse(iso), "salt", { stable: true });
    expect(night("2026-12-13T23:59:00Z")).toBe(night("2026-12-14T00:01:00Z"));
  });
});

describe("a round withdrawn after the deck was dealt", () => {
  it("answers with a friendly withdrawn notice, not an error, and stores nothing", async () => {
    const d = await testDb();
    db = d;
    const post = (body: unknown) => answerPost({ request: new Request("https://x.test/api/play/answer", { method: "POST", headers: { origin: "https://x.test", "content-type": "application/json" }, body: JSON.stringify(body) }), url: new URL("https://x.test/api/play/answer"), clientAddress: "5.5.5.5" } as never);
    const r = await post({ clash: 4242, pick: "clash" });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: false, withdrawn: true });
    expect(await d.sql`SELECT 1 FROM plays`).toHaveLength(0);
    expect((await post({ clash: 4242, pick: "maybe" })).status).toBe(400);
    const play = readFileSync("src/scripts/play.ts", "utf8");
    expect(play).toContain("a.withdrawn");
    expect(play).toContain("deck.splice(at, 1)");
    await d.close();
  }, 60000);
});
