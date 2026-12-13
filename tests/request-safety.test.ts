import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { testDb } from "./helpers/db.ts";
import { addFlag } from "../src/lib/engagement.ts";
import { listClashes } from "../src/lib/store.ts";
import { callerBucket, callerNetwork } from "../src/lib/ratelimit.ts";
import { guardPost, isJson, sameSiteOrigin } from "../src/lib/request-guard.ts";
import { isPrivateAddress } from "../src/lib/fetcher.ts";
import { safeLookup } from "../src/lib/pinned-fetch.ts";

async function seedTwo() {
  const d = await testDb();
  const [site] = await d.sql<{ id: number }>`INSERT INTO sites (domain, source, base_url, published_at) VALUES ('t.test', 'llms', 'https://t.test', NOW()) RETURNING id`;
  const ids: number[] = [];
  const clashIds: number[] = [];
  for (const n of [1, 2, 3]) {
    const [p] = await d.sql<{ id: number }>`INSERT INTO pages (site_id, url, status, sha256, title, snippet_count) VALUES (${site.id}, ${"https://t.test/" + n}, 'read', ${"s" + n}, 'P', 1) RETURNING id`;
    const f = async (q: string, v: string) => (await d.sql<{ id: number }>`INSERT INTO facts (page_id, page_sha, subject, attribute, quote, quote_offset, model, value_text, unit, qualifier, dimension, unit_norm) VALUES (${p.id}, ${"s" + n}, 'S', ${"attr" + n}, ${q}, 0, 'm', ${v}, 'days', 'exact', 'time', 's') RETURNING id`)[0].id;
    const a = await f(`kept 3 days ${n}`, "3");
    const b = await f(`kept 7 days ${n}`, "7");
    ids.push(a, b);
    const [pr] = await d.sql<{ id: number }>`INSERT INTO pairs (fact_a, fact_b, values_differ, kind, match_level, site_id) VALUES (${Math.min(a, b)}, ${Math.max(a, b)}, TRUE, 'differs', 'strict', ${site.id}) RETURNING id`;
    const [c] = await d.sql<{ id: number }>`INSERT INTO clashes (pair_id, verdict, strength, agreeing, voted, fix_tokens_in, fix_tokens_out) VALUES (${pr.id}, 'red', '3of3', 3, 3, 1, 1) RETURNING id`;
    clashIds.push(c.id);
  }
  return { d, site: site.id, clashIds };
}

describe("reader reports", () => {
  it("never hide a card a person has checked, however many readers report it; an unchecked card is hidden by two", async () => {
    const { d, site, clashIds: [plain, checked, notClash] } = await seedTwo();
    await d.sql`UPDATE clashes SET hand_checked = TRUE WHERE id = ${checked}`;
    await d.sql`UPDATE clashes SET checked_not_clash = TRUE, verdict = 'grey' WHERE id = ${notClash}`;
    for (const id of [plain, checked, notClash]) {
      expect((await addFlag(d, id, "flag:a", null))?.hidden).toBe(false);
      const r = await addFlag(d, id, "flag:b", null);
      expect(r?.hidden, `card ${id}`).toBe(id === plain);
    }
    const listed = (await listClashes(d, site)).map((c) => c.id);
    expect(listed).toContain(checked);
    expect(listed).toContain(notClash);
    expect(listed).not.toContain(plain);
    await d.close();
  }, 60000);

  it("are counted once per caller on a name that does not change at midnight", () => {
    const day1 = Date.parse("2026-12-13T10:00:00Z");
    const day2 = Date.parse("2026-12-14T10:00:00Z");
    const stable = (now: number, ip: string) => callerBucket("flag", ip, () => now, "salt", { stable: true });
    expect(stable(day1, "203.0.113.9")).toBe(stable(day2, "203.0.113.9"));
    expect(stable(day1, "203.0.113.9")).not.toBe(stable(day1, "203.0.113.10"));
    expect(callerBucket("flag", "203.0.113.9", () => day1, "salt")).not.toBe(callerBucket("flag", "203.0.113.9", () => day2, "salt"));
    const src = readFileSync("src/pages/api/clashes/flag.ts", "utf8");
    expect(src).toContain("stable: true");
  });
});

describe("one caller, however its address is written", () => {
  it("takes an IPv6 caller by its /64 prefix and a mapped IPv4 address as the IPv4 address", () => {
    expect(callerNetwork("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe(callerNetwork("2001:db8:1:2::1"));
    expect(callerNetwork("2001:db8:1:2::1")).not.toBe(callerNetwork("2001:db8:1:3::1"));
    expect(callerNetwork("[2001:DB8:1:2::1]")).toBe("2001:0db8:0001:0002::/64");
    expect(callerNetwork("::ffff:203.0.113.9")).toBe("203.0.113.9");
    expect(callerBucket("live", "2001:db8:1:2:1::9", Date.now, "s")).toBe(callerBucket("live", "2001:db8:1:2:ffff::1", Date.now, "s"));
  });
});

describe("routes that change data", () => {
  const site = new URL("https://twotruths.example/api/live/start");
  const req = (headers: Record<string, string>) => new Request(site, { method: "POST", headers, body: "{}" });
  it("need a same-site Origin and, for JSON routes, application/json", () => {
    expect(guardPost(req({ "content-type": "application/json", origin: "https://twotruths.example" }), site)).toBeNull();
    expect(guardPost(req({ "content-type": "application/json; charset=utf-8", origin: "https://twotruths.example" }), site)).toBeNull();
    expect(guardPost(req({ "content-type": "application/json" }), site)?.status).toBe(403);
    expect(guardPost(req({ "content-type": "application/json", origin: "https://evil.example" }), site)?.status).toBe(403);
    expect(guardPost(req({ "content-type": "application/json", origin: "null" }), site)?.status).toBe(403);
    expect(guardPost(req({ "content-type": "text/plain", origin: "https://twotruths.example" }), site)?.status).toBe(415);
    expect(guardPost(req({ "content-type": "application/x-www-form-urlencoded", origin: "https://twotruths.example" }), site, false)).toBeNull();
    expect(isJson(req({ "content-type": "application/jsonx" }))).toBe(false);
    expect(sameSiteOrigin(req({ origin: "https://twotruths.example.evil.test" }), site)).toBe(false);
  });
  it("are all behind the guard", () => {
    for (const f of ["src/pages/api/live/start.ts", "src/pages/api/play/answer.ts", "src/pages/api/clashes/flag.ts"]) expect(readFileSync(f, "utf8"), f).toContain("guardPost(request, url");
  });
});

describe("addresses a check must never connect to", () => {
  it("block the whole 192.0.0.0/24 range and the documentation ranges", () => {
    for (const ip of ["192.0.0.0", "192.0.0.1", "192.0.0.170", "192.0.0.255", "192.0.2.7", "198.51.100.4", "203.0.113.50"]) expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ["192.0.1.1", "192.0.3.1", "198.51.101.1"]) expect(isPrivateAddress(ip), ip).toBe(false);
  });

  const lookup = (answers: { address: string; family: number }[], all = false) =>
    new Promise<{ err: Error | null; a?: unknown; f?: number }>((ok) => safeLookup("docs.example.com", { all }, (err, a, f) => ok({ err, a, f }), async () => answers));
  it("check the answer at the moment the connection is made, so a host that changes its answer is refused", async () => {
    expect((await lookup([{ address: "93.184.216.34", family: 4 }])).a).toBe("93.184.216.34");
    expect((await lookup([{ address: "93.184.216.34", family: 4 }], true)).a).toEqual([{ address: "93.184.216.34", family: 4 }]);
    expect((await lookup([{ address: "127.0.0.1", family: 4 }])).err?.message).toContain("private");
    expect((await lookup([{ address: "93.184.216.34", family: 4 }, { address: "192.0.0.8", family: 4 }])).err?.message).toContain("private");
    expect((await lookup([{ address: "::1", family: 6 }], true)).err).not.toBeNull();
    expect((await lookup([])).err).not.toBeNull();
  });
  it("the live check fetches through the pinned lookup", () => {
    expect(readFileSync("netlify/functions/live-check-background.mts", "utf8")).toContain("fetchImpl: pinnedFetch");
  });
});
