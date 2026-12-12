import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { testDb } from "./helpers/db.ts";
import * as store from "../src/lib/store.ts";

type Db = Awaited<ReturnType<typeof testDb>>;

/** A table row "On-schedule backup retention | 3 days | 7 days | 30 days" holds one quote and several facts. */
async function planTable(d: Db) {
  const [site] = await d.sql<{ id: number }>`INSERT INTO sites (domain, source, base_url) VALUES ('t.test', 'llms', 'https://t.test') RETURNING id`;
  const page = async (url: string) => (await d.sql<{ id: number }>`INSERT INTO pages (site_id, url, status, sha256, title) VALUES (${site.id}, ${url}, 'read', ${"sha" + url}, 'T') RETURNING id`)[0].id;
  const rowPage = await page("https://t.test/billing");
  const otherPage = await page("https://t.test/plans");
  const row = "On-schedule backup retention | 3 days | 7 days | 30 days";
  const fact = async (pageId: number, sha: string, quote: string, scope: string, value: string, off: number) =>
    (await d.sql<{ id: number }>`INSERT INTO facts (page_id, page_sha, subject, attribute, scope, quote, quote_offset, model, value_text, qualifier, dimension, unit_norm)
      VALUES (${pageId}, ${sha}, 'DB', 'backup retention', ${scope}, ${quote}, ${off}, 'm', ${value}, 'exact', 'time', 's') RETURNING id`)[0].id;
  const free = await fact(rowPage, "shahttps://t.test/billing", row, "Free plan", "3", 0);
  const pro = await fact(rowPage, "shahttps://t.test/billing", row, "Pro plan", "30", 0);
  const otherFree = await fact(otherPage, "shahttps://t.test/plans", "Free: 7-day backup retention", "Free plan", "7", 10);
  const otherPro = await fact(otherPage, "shahttps://t.test/plans", "Pro: 7-day backup retention", "Pro plan", "7", 40);
  const pair = async (a: number, b: number) => (await d.sql<{ id: number }>`INSERT INTO pairs (fact_a, fact_b, values_differ, kind, match_level, site_id) VALUES (${a}, ${b}, TRUE, 'differs', 'strict', ${site.id}) RETURNING id`)[0].id;
  const pFree = await pair(free, otherFree);
  const pPro = await pair(pro, otherPro);
  const red = { verdict: "red" as const, strength: "3of3" as const, agreeing: 3, voted: 3 };
  await store.saveClash(d, pFree, red, null);
  await store.saveClash(d, pPro, red, null);
  const clashes = await store.listClashes(d, site.id);
  const byPair = (p: number) => clashes.find((c) => c.pairId === p)!;
  return { site: site.id, pFree, pPro, free: byPair(pFree).id, pro: byPair(pPro).id, red };
}

describe("a hand check belongs to one fact, not to the quote it sits in", () => {
  it("confirming the Free card does not mark the Pro card checked", async () => {
    const d = await testDb();
    const t = await planTable(d);
    await store.handCheck(d, t.free, { action: "confirm" });
    const cl = await store.listClashes(d, t.site);
    expect(cl.find((c) => c.id === t.free)).toMatchObject({ handChecked: true });
    expect(cl.find((c) => c.id === t.pro)).toMatchObject({ handChecked: false, verdict: "red" });
    // judging the Pro pair again must not pick up the Free check
    await store.saveClash(d, t.pPro, t.red, null);
    expect((await store.listClashes(d, t.site)).find((c) => c.id === t.pro)!.handChecked).toBe(false);
    await d.close();
  });

  it("ruling out the Pro card leaves the confirmed Free red alone, also after both are judged again", async () => {
    const d = await testDb();
    const t = await planTable(d);
    await store.handCheck(d, t.free, { action: "confirm" });
    await store.handCheck(d, t.pro, { action: "not_clash" , note: "Pro plan is a different tier" });
    await store.saveClash(d, t.pFree, t.red, null);
    await store.saveClash(d, t.pPro, t.red, null);
    const cl = await store.listClashes(d, t.site);
    expect(cl.find((c) => c.id === t.free)).toMatchObject({ verdict: "red", handChecked: true, checkedNotClash: false });
    expect(cl.find((c) => c.id === t.pro)).toMatchObject({ verdict: "grey", checkedNotClash: true, checkNote: "Pro plan is a different tier" });
    expect(await d.sql`SELECT 1 FROM hand_checks`).toHaveLength(2);
    await d.close();
  });

  it("writes the same key for the same facts in either order and with different spacing or case", async () => {
    const d = await testDb();
    const [a] = await d.sql<{ k: string }>`SELECT hand_check_key(hand_check_side('u', 'A  Quote', 'Backup Retention', 'Free  Plan', '3'), hand_check_side('v', 'b', 'x', NULL, '7')) AS k`;
    const [b] = await d.sql<{ k: string }>`SELECT hand_check_key(hand_check_side('v', 'b', 'X', '', '7'), hand_check_side('u', 'a quote', 'backup retention', 'free plan', '3')) AS k`;
    expect(a.k).toBe(b.k);
    await d.close();
  });
});

describe("migration 0013 rebuilds the keys", () => {
  it("keeps checks that are unambiguous and lists, instead of guessing, two clashes with the same facts that were checked differently", async () => {
    const d = await testDb();
    const t = await planTable(d);
    await store.handCheck(d, t.free, { action: "confirm" });
    // a second model reads the same facts again, so a second clash has the same key but was ruled out
    const [pf] = await d.sql<{ fa: number; fb: number }>`SELECT fact_a AS fa, fact_b AS fb FROM pairs WHERE id = ${t.pFree}`;
    const copy = async (id: number) => (await d.sql<{ id: number }>`INSERT INTO facts (page_id, page_sha, subject, attribute, scope, quote, quote_offset, model, value_text, qualifier, dimension, unit_norm)
      SELECT page_id, page_sha, subject, attribute, scope, quote, quote_offset, 'm2', value_text, qualifier, dimension, unit_norm FROM facts WHERE id = ${id} RETURNING id`)[0].id;
    const p2 = (await d.sql<{ id: number }>`INSERT INTO pairs (fact_a, fact_b, values_differ, kind, match_level, site_id) VALUES (${await copy(pf.fa)}, ${await copy(pf.fb)}, TRUE, 'differs', 'strict', ${t.site}) RETURNING id`)[0].id;
    await store.saveClash(d, p2, t.red, null);
    const [c2] = await d.sql<{ id: number }>`SELECT id FROM clashes WHERE pair_id = ${p2}`;
    await d.sql`UPDATE clashes SET verdict = 'grey', checked_not_clash = TRUE, check_note = 'other' WHERE id = ${c2.id}`;
    await store.handCheck(d, t.pro, { action: "confirm" });
    // run the migration again over this state
    const sql = readFileSync("netlify/database/migrations/0013_hand_check_keys.sql", "utf8")
      .replace(/CREATE FUNCTION/g, "CREATE OR REPLACE FUNCTION")
      .replace("CREATE TABLE hand_check_conflicts", "DROP TABLE hand_check_conflicts; CREATE TABLE hand_check_conflicts");
    await d.exec(sql);
    const kept = await d.sql<{ kind: string }>`SELECT kind FROM hand_checks`;
    expect(kept).toEqual([{ kind: "confirm" }]);
    expect(await d.sql<{ note: string }>`SELECT note FROM hand_check_conflicts`).toHaveLength(1);
    await d.close();
  }, 30000);
});

describe("rule: a check key holds every column that makes a fact unique", () => {
  it("keeps the check of each fact of a table row apart, for rows with 2 to 5 plans and any pattern of checks", async () => {
    let seed = 99;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let round = 0; round < 6; round++) {
      const d = await testDb();
      const plans = 2 + Math.floor(rnd() * 4);
      const [site] = await d.sql<{ id: number }>`INSERT INTO sites (domain, source, base_url) VALUES ('r.test', 'llms', 'https://r.test') RETURNING id`;
      const mk = async (url: string) => (await d.sql<{ id: number }>`INSERT INTO pages (site_id, url, status, sha256, title) VALUES (${site.id}, ${url}, 'read', ${"s" + url}, 'T') RETURNING id`)[0].id;
      const rowPage = await mk("https://r.test/row");
      const otherPage = await mk("https://r.test/other");
      const row = "Retention | " + Array.from({ length: plans }, (_, i) => `${i + 1} days`).join(" | ");
      const clashIds: number[] = [];
      const pairIds: number[] = [];
      for (let i = 0; i < plans; i++) {
        const f = async (page: number, sha: string, quote: string, scope: string, v: string, off: number) =>
          (await d.sql<{ id: number }>`INSERT INTO facts (page_id, page_sha, subject, attribute, scope, quote, quote_offset, model, value_text, qualifier, dimension, unit_norm)
            VALUES (${page}, ${sha}, 'DB', 'retention', ${scope}, ${quote}, ${off}, 'm', ${v}, 'exact', 'time', 's') RETURNING id`)[0].id;
        const a = await f(rowPage, "srow", row, `Plan ${i}`, String(i + 1), 0);
        const b = await f(otherPage, "sother", `Plan ${i}: 30-day retention`, `Plan ${i}`, "30", 10 + i);
        const [pr] = await d.sql<{ id: number }>`INSERT INTO pairs (fact_a, fact_b, values_differ, kind, match_level, site_id) VALUES (${a}, ${b}, TRUE, 'differs', 'strict', ${site.id}) RETURNING id`;
        pairIds.push(pr.id);
        await store.saveClash(d, pr.id, { verdict: "red", strength: "3of3", agreeing: 3, voted: 3 }, null);
      }
      const list = await store.listClashes(d, site.id);
      for (const p of pairIds) clashIds.push(list.find((c) => c.pairId === p)!.id);
      const checked = clashIds.map(() => rnd() < 0.5);
      for (const [i, id] of clashIds.entries()) if (checked[i]) await store.handCheck(d, id, rnd() < 0.5 ? { action: "confirm" } : { action: "not_clash", note: "n" });
      for (const p of pairIds) await store.saveClash(d, p, { verdict: "red", strength: "3of3", agreeing: 3, voted: 3 }, null);
      const after = await store.listClashes(d, site.id);
      for (const [i, p] of pairIds.entries()) {
        const c = after.find((x) => x.pairId === p)!;
        expect(c.handChecked || c.checkedNotClash, `round ${round} plan ${i}`).toBe(checked[i]);
      }
      expect((await d.sql`SELECT 1 FROM hand_checks`).length).toBe(checked.filter(Boolean).length);
      await d.close();
    }
  }, 120000);
});

describe("a check applies to every clash that shares its key", () => {
  it("checking one clash of a contradiction read twice checks the other, and ruling it out later moves both", async () => {
    const d = await testDb();
    const t = await planTable(d);
    const [pf] = await d.sql<{ fa: number; fb: number }>`SELECT fact_a AS fa, fact_b AS fb FROM pairs WHERE id = ${t.pFree}`;
    const copy = async (id: number) => (await d.sql<{ id: number }>`INSERT INTO facts (page_id, page_sha, subject, attribute, scope, quote, quote_offset, model, value_text, qualifier, dimension, unit_norm)
      SELECT page_id, page_sha, subject, attribute, scope, quote, quote_offset, 'm2', value_text, qualifier, dimension, unit_norm FROM facts WHERE id = ${id} RETURNING id`)[0].id;
    const x = await copy(pf.fa);
    const y = await copy(pf.fb);
    const [lo, hi] = x < y ? [x, y] : [y, x];
    const [p2] = await d.sql<{ id: number }>`INSERT INTO pairs (fact_a, fact_b, values_differ, kind, match_level, site_id) VALUES (${lo}, ${hi}, TRUE, 'differs', 'strict', ${t.site}) RETURNING id`;
    await store.saveClash(d, p2.id, t.red, null);
    await store.handCheck(d, t.free, { action: "confirm" });
    let list = await store.listClashes(d, t.site);
    expect(list.filter((c) => c.pairId === t.pFree || c.pairId === p2.id).map((c) => c.handChecked)).toEqual([true, true]);
    expect(list.find((c) => c.id === t.pro)!.handChecked).toBe(false);
    await store.handCheck(d, t.free, { action: "not_clash", note: "same plan" });
    list = await store.listClashes(d, t.site);
    expect(list.filter((c) => c.pairId === t.pFree || c.pairId === p2.id).map((c) => c.checkedNotClash)).toEqual([true, true]);
    await d.close();
  }, 30000);
});

describe("migration 0017 puts old pairs in order", () => {
  it("swaps reversed pairs, and when both orders exist keeps the one with the clash", async () => {
    const { readFileSync } = await import("node:fs");
    const d = await testDb();
    const t = await planTable(d);
    await d.sql`ALTER TABLE pairs DROP CONSTRAINT pairs_ordered`;
    const [pf] = await d.sql<{ fa: number; fb: number }>`SELECT fact_a AS fa, fact_b AS fb FROM pairs WHERE id = ${t.pFree}`;
    // reverse the Free pair that has a clash, and add its forward twin without one
    await d.sql`UPDATE pairs SET fact_a = ${pf.fb}, fact_b = ${pf.fa} WHERE id = ${t.pFree}`;
    await d.sql`INSERT INTO pairs (fact_a, fact_b, values_differ, kind, match_level, site_id) VALUES (${pf.fa}, ${pf.fb}, TRUE, 'differs', 'strict', ${t.site})`;
    // and reverse the Pro pair alone
    const [pp] = await d.sql<{ fa: number; fb: number }>`SELECT fact_a AS fa, fact_b AS fb FROM pairs WHERE id = ${t.pPro}`;
    await d.sql`UPDATE pairs SET fact_a = ${pp.fb}, fact_b = ${pp.fa} WHERE id = ${t.pPro}`;
    await d.exec(readFileSync("netlify/database/migrations/0017_pairs_ordered.sql", "utf8"));
    const rows = await d.sql<{ id: number; fact_a: number; fact_b: number }>`SELECT id, fact_a, fact_b FROM pairs ORDER BY id`;
    expect(rows.every((r) => r.fact_a < r.fact_b)).toBe(true);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.id).sort()).toEqual([t.pFree, t.pPro].sort());
    expect((await d.sql`SELECT 1 FROM clashes`).length).toBe(2);
    await expect(d.sql`INSERT INTO pairs (fact_a, fact_b, values_differ, kind, match_level, site_id) VALUES (${pf.fb}, ${pf.fa}, TRUE, 'differs', 'strict', ${t.site})`).rejects.toThrow();
    await d.close();
  }, 30000);
});
