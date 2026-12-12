import { describe, expect, it } from "vitest";
import { testDb } from "./helpers/db.ts";
import * as store from "../src/lib/store.ts";
import { placeFacts } from "../src/core/position.ts";
import { normaliseFactValue } from "../src/core/units.ts";

type Db = Awaited<ReturnType<typeof testDb>>;

const mk = (subject: string, attribute: string, value: string, unit: string, quote: string) => ({
  subject, attribute, scope: "Free plan", value, unit, quote, quoteOffset: 0, norm: normaliseFactValue(value, unit, attribute), snippetHash: "h" + attribute, quoteVerified: true,
}) as never;

/** Two pages, each with one quote that holds two facts that share a number: "100 requests per minute and 100 MB of storage". */
async function sharedNumber(d: Db, a = "Free plan: 100 requests per minute and 100 MB of storage", b = "Free plan: 60 requests per minute and 60 MB of storage", vals: [string, string] = ["100", "60"], attrs: [[string, string], [string, string]] = [["rate limit", "requests per minute"], ["storage limit", "MB"]]) {
  const [site] = await d.sql<{ id: number }>`INSERT INTO sites (domain, source, base_url) VALUES ('t.test', 'llms', 'https://t.test') RETURNING id`;
  const pg = async (url: string) => (await d.sql<{ id: number }>`INSERT INTO pages (site_id, url, status, sha256, title) VALUES (${site.id}, ${url}, 'read', ${"sha" + url}, 'T') RETURNING id`)[0].id;
  const [p1, p2] = [await pg("https://t.test/one"), await pg("https://t.test/two")];
  await store.saveFacts(d, { id: p1, sha: "shahttps://t.test/one" }, "m", [mk("API", attrs[0][0], vals[0], attrs[0][1], a), mk("Storage", attrs[1][0], vals[0], attrs[1][1], a)] as never, true);
  await store.saveFacts(d, { id: p2, sha: "shahttps://t.test/two" }, "m", [mk("API", attrs[0][0], vals[1], attrs[0][1], b), mk("Storage", attrs[1][0], vals[1], attrs[1][1], b)] as never, true);
  const f = await d.sql<{ id: number; attribute: string; page_id: number }>`SELECT id, attribute, page_id FROM facts ORDER BY id`;
  const of = (page: number, attr: string) => f.find((x) => x.page_id === page && x.attribute === attr)!.id;
  const pair = async (x: number, y: number) => (await d.sql<{ id: number }>`INSERT INTO pairs (fact_a, fact_b, values_differ, kind, match_level, site_id) VALUES (${Math.min(x, y)}, ${Math.max(x, y)}, TRUE, 'differs', 'strict', ${site.id}) RETURNING id`)[0].id;
  const red = { verdict: "red" as const, strength: "3of3" as const, agreeing: 3, voted: 3 };
  const reqPair = await pair(of(p1, attrs[0][0]), of(p2, attrs[0][0]));
  const mbPair = await pair(of(p1, attrs[1][0]), of(p2, attrs[1][0]));
  await store.saveClash(d, reqPair, red, null);
  await store.saveClash(d, mbPair, red, null);
  const cl = await store.listClashes(d, site.id);
  return { site: site.id, req: cl.find((c) => c.pairId === reqPair)!.id, mb: cl.find((c) => c.pairId === mbPair)!.id, reqPair, mbPair, red, list: () => store.listClashes(d, site.id) };
}

describe("a hand check belongs to the fact's own number, not the first place that number appears", () => {
  it("ruling out the requests card does not grey the storage card that shares its number", async () => {
    const d = await testDb();
    const t = await sharedNumber(d);
    await store.handCheck(d, t.req, { action: "not_clash", note: "different plan" });
    let cl = await t.list();
    expect(cl.find((c) => c.id === t.req)).toMatchObject({ verdict: "grey", checkedNotClash: true });
    expect(cl.find((c) => c.id === t.mb)).toMatchObject({ verdict: "red", checkedNotClash: false, handChecked: false });
    await store.saveClash(d, t.reqPair, t.red, null);
    await store.saveClash(d, t.mbPair, t.red, null);
    cl = await t.list();
    expect(cl.find((c) => c.id === t.mb)).toMatchObject({ verdict: "red", checkedNotClash: false });
    expect(cl.find((c) => c.id === t.req)).toMatchObject({ verdict: "grey", checkedNotClash: true });
    await d.close();
  });

  it("and the other way round: ruling out the storage card leaves the requests card red", async () => {
    const d = await testDb();
    const t = await sharedNumber(d);
    await store.handCheck(d, t.mb, { action: "confirm" });
    const cl = await t.list();
    expect(cl.find((c) => c.id === t.mb)).toMatchObject({ handChecked: true });
    expect(cl.find((c) => c.id === t.req)).toMatchObject({ handChecked: false, verdict: "red" });
    await d.close();
  });

  it("the number written as megabytes or MB, or with a comma, finds the same place", () => {
    const f = (value: string, unit: string, quote: string) => ({ quote, valueText: value, unit, unitNorm: normaliseFactValue(value, unit, "storage")?.unit ?? null, attribute: "storage" });
    const q = "Free: 100 requests per minute, 100 megabytes of storage";
    const [a] = placeFacts([f("100", "MB", q)]);
    expect(a.pos).toBe(q.toLowerCase().indexOf("100 megabytes") + 1);
    const q2 = "up to 1,000 seats and 1,000 MB";
    const [b] = placeFacts([f("1000", "MB", q2)]);
    expect(b.pos).toBe(q2.toLowerCase().lastIndexOf("1,000") + 1);
  });

  it("the same number and the same unit twice in one quote get separate checks, each applying to its own clash only", async () => {
    const d = await testDb();
    const twice = "Free plan: 100 MB for logs and 100 MB for metrics";
    const t = await sharedNumber(d, twice, "Free plan: 60 MB for logs and 60 MB for metrics", ["100", "60"], [["logs size", "MB"], ["metrics size", "MB"]]);
    const places = await d.sql<{ attribute: string; value_pos: number; value_occ: number }>`SELECT attribute, value_pos, value_occ FROM facts WHERE quote = ${twice} ORDER BY id`;
    expect(places.map((p) => p.value_occ)).toEqual([0, 1]);
    expect(places[0].value_pos).not.toBe(places[1].value_pos);
    // the two clashes now have different keys, so one check is never spread to the other
    await store.handCheck(d, t.req, { action: "not_clash", note: "only this one" });
    const cl = await t.list();
    expect(cl.filter((c) => c.checkedNotClash)).toHaveLength(1);
    await d.close();
  });

  it("a fact saved before positions were recorded gets one by code, and its old check is moved to its new key", async () => {
    const d = await testDb();
    const t = await sharedNumber(d);
    await store.handCheck(d, t.mb, { action: "confirm" });
    const keyNow = (await d.sql<{ pair_key: string }>`SELECT pair_key FROM hand_checks`)[0].pair_key;
    // as it was before: no positions, and a key made from the first place the number appears
    await d.sql`UPDATE facts SET value_pos = NULL, value_occ = NULL`;
    const [{ old }] = await d.sql<{ old: string }>`
      SELECT hand_check_key(hand_check_side2(pa.url, fa.quote, fa.value_text), hand_check_side2(pb.url, fb.quote, fb.value_text)) AS old
      FROM pairs pr JOIN facts fa ON fa.id = pr.fact_a JOIN pages pa ON pa.id = fa.page_id JOIN facts fb ON fb.id = pr.fact_b JOIN pages pb ON pb.id = fb.page_id WHERE pr.id = ${t.mbPair}`;
    await d.sql`UPDATE hand_checks SET pair_key = ${old}`;
    expect(await store.backfillValuePositions(d)).toBe(4);
    expect(await store.backfillValuePositions(d)).toBe(0);
    await store.rekeyHandChecks(d);
    const rows = await d.sql<{ pair_key: string; kind: string }>`SELECT pair_key, kind FROM hand_checks`;
    // the old key named both clashes (that was the fault), so the check is copied to each; nothing is lost
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.pair_key)).toContain(keyNow);
    expect(new Set(rows.map((r) => r.kind))).toEqual(new Set(["confirm"]));
    await store.reapplyHandChecks(d);
    const cl = await t.list();
    expect(cl.find((c) => c.id === t.mb)).toMatchObject({ handChecked: true });
    await d.close();
  });
});

describe("migrations 0017 to 0020 can be run again", () => {
  it("leave the pairs, the hand checks and their keys exactly as they were", async () => {
    const { readFileSync } = await import("node:fs");
    const d = await testDb();
    const t = await sharedNumber(d);
    await store.handCheck(d, t.req, { action: "not_clash", note: "different plan" });
    await store.handCheck(d, t.mb, { action: "confirm" });
    const snap = async () => JSON.stringify([await d.sql`SELECT * FROM pairs ORDER BY id`, await d.sql`SELECT pair_key, kind, note FROM hand_checks ORDER BY id`, await d.sql`SELECT id, value_pos, value_occ FROM facts ORDER BY id`, await d.sql`SELECT * FROM hand_check_conflicts`]);
    const before = await snap();
    for (let round = 0; round < 2; round++) {
      for (const f of ["0017_pairs_ordered", "0018_hand_check_keys_v2", "0019_site_publish", "0020_positions_batches"]) await d.exec(readFileSync(`netlify/database/migrations/${f}.sql`, "utf8"));
    }
    expect(await snap()).toBe(before);
    expect((await d.sql`SELECT 1 FROM hand_checks`).length).toBe(2);
    await d.close();
  }, 60000);
});

describe("repairing a fix that points at the wrong side", () => {
  it("sets fix_side from the words the fix shares with each quote, and leaves a right side and an unclear one alone", async () => {
    const d = await testDb();
    const t = await sharedNumber(d, "Free plan: 100 requests per minute and 100 MB of storage", "Starter tier allows sixty calls each minute and 60 MB of disk");
    // the fix rewords page two's sentence, but the side was left pointing at page one
    await d.sql`UPDATE clashes SET fix_text = 'Starter tier allows one hundred calls each minute and 100 MB of disk.', fix_side = 'a' WHERE pair_id = ${t.reqPair}`;
    await d.sql`UPDATE clashes SET fix_text = 'Settings', fix_side = 'a' WHERE pair_id = ${t.mbPair}`;
    expect(await store.repairFixSides(d)).toBe(1);
    const cl = await t.list();
    expect(cl.find((c) => c.pairId === t.reqPair)!.fixSide).toBe("b");
    expect(cl.find((c) => c.pairId === t.mbPair)!.fixSide).toBe("a");
    expect(await store.repairFixSides(d)).toBe(0);
    await d.close();
  });
});
