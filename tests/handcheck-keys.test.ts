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

describe("a check does not depend on how a model worded the fact", () => {
  it("keeps both a confirm and a not_clash when the pages are read again with reworded attribute, scope and value", async () => {
    const d = await testDb();
    const t = await planTable(d);
    await store.handCheck(d, t.free, { action: "confirm" });
    await store.handCheck(d, t.pro, { action: "not_clash", note: "Pro is another tier" });
    // a re-extraction: the facts are written again, with the model's words changed
    await d.sql`UPDATE facts SET attribute = 'how long backups are kept', scope = 'on the ' || lower(scope), subject = 'Netlify Database', value_text = value_text || ' days'`;
    await d.sql`DELETE FROM clashes`;
    await store.saveClash(d, t.pFree, t.red, null);
    await store.saveClash(d, t.pPro, t.red, null);
    const list = await store.listClashes(d, t.site);
    expect(list.find((c) => c.pairId === t.pFree)).toMatchObject({ handChecked: true, verdict: "red" });
    expect(list.find((c) => c.pairId === t.pPro)).toMatchObject({ checkedNotClash: true, verdict: "grey", checkNote: "Pro is another tier" });
    await d.close();
  }, 30000);

  it("writes the number the same way whatever the unit spacing, thousands commas or letter case", async () => {
    const d = await testDb();
    const k = async (url: string, quote: string, value: string) => (await d.sql<{ k: string }>`SELECT hand_check_side2(${url}, ${quote}, ${value}) AS k`)[0].k;
    expect(await k("u", "Limit: 5MB per file", "5MB")).toBe(await k("u", "Limit: 5MB per file", "5 MB"));
    expect(await k("u", "Up to 1,000 requests", "1,000")).toBe(await k("u", "UP TO 1,000   requests", "1000"));
    expect(await k("u", "3 days | 30 days", "3")).not.toBe(await k("u", "3 days | 30 days", "30"));
    expect(await k("u", "5 MB and 5 MB", "5")).toContain("\t1\t");
    expect(await k("u", "Unlimited requests", "Unlimited")).toContain("unlimited");
    await d.close();
  });

  it("keeps a check whose clash is gone, and puts it back when the pair is found again", async () => {
    const d = await testDb();
    const t = await planTable(d);
    await store.handCheck(d, t.free, { action: "confirm" });
    await d.sql`DELETE FROM facts`;
    expect(await d.sql`SELECT 1 FROM hand_checks`).toHaveLength(1);
    // the pages are read again, with other wording
    const t2 = await planTable2(d, t.site);
    const list = await store.listClashes(d, t.site);
    expect(list.find((c) => c.pairId === t2.pFree)).toMatchObject({ handChecked: true });
    expect(list.find((c) => c.pairId === t2.pPro)).toMatchObject({ handChecked: false });
    await d.close();
  }, 30000);
});

/** The same two pages read again: the same quotes and numbers, other words from the model. */
async function planTable2(d: Db, siteId: number) {
  const pages = await d.sql<{ id: number; url: string }>`SELECT id, url FROM pages WHERE site_id = ${siteId} ORDER BY id`;
  const row = pages.find((p) => p.url.endsWith("/billing"))!;
  const other = pages.find((p) => p.url.endsWith("/plans"))!;
  const f = async (pageId: number, sha: string, quote: string, scope: string, v: string, off: number) =>
    (await d.sql<{ id: number }>`INSERT INTO facts (page_id, page_sha, subject, attribute, scope, quote, quote_offset, model, value_text, qualifier, dimension, unit_norm)
      VALUES (${pageId}, ${sha}, 'Database', 'retention window', ${scope}, ${quote}, ${off}, 'm', ${v}, 'exact', 'time', 's') RETURNING id`)[0].id;
  const rowQuote = "On-schedule backup retention | 3 days | 7 days | 30 days";
  const a1 = await f(row.id, "shahttps://t.test/billing", rowQuote, "free", "3 days", 0);
  const a2 = await f(row.id, "shahttps://t.test/billing", rowQuote, "pro", "30 days", 0);
  const b1 = await f(other.id, "shahttps://t.test/plans", "Free: 7-day backup retention", "free", "7 days", 10);
  const b2 = await f(other.id, "shahttps://t.test/plans", "Pro: 7-day backup retention", "pro", "7 days", 40);
  const pair = async (a: number, b: number) => (await d.sql<{ id: number }>`INSERT INTO pairs (fact_a, fact_b, values_differ, kind, match_level, site_id) VALUES (${Math.min(a, b)}, ${Math.max(a, b)}, TRUE, 'differs', 'strict', ${siteId}) RETURNING id`)[0].id;
  const pFree = await pair(a1, b1);
  const pPro = await pair(a2, b2);
  const red = { verdict: "red" as const, strength: "3of3" as const, agreeing: 3, voted: 3 };
  await store.saveClash(d, pFree, red, null);
  await store.saveClash(d, pPro, red, null);
  return { pFree, pPro };
}

describe("migration 0018 recomputes keys in place and lists what it cannot decide", () => {
  const sqlOf = () => {
    const { readFileSync } = require("node:fs") as typeof import("node:fs");
    return readFileSync("netlify/database/migrations/0018_hand_check_keys_v2.sql", "utf8")
      .replace(/CREATE FUNCTION/g, "CREATE OR REPLACE FUNCTION")
      .replace(/ALTER TABLE hand_check_conflicts ADD COLUMN[^;]*;/g, "");
  };
  const side = (url: string, quote: string, attr: string, scope: string, value: string) => [url, quote, attr, scope, value].join("\t");
  const oldKey = (a: string, b: string) => [a, b].sort().join("\n");
  it("keeps every check: rebuilds the ones that are clear, keeps orphans, and sets aside the ones whose verdicts disagree", async () => {
    const d = await testDb();
    const [site] = await d.sql<{ id: number }>`INSERT INTO sites (domain, source, base_url) VALUES ('m.test', 'llms', 'https://m.test') RETURNING id`;
    const row = "on-schedule backup retention | 3 days | 7 days";
    const sideA = (attr: string, scope: string, v: string) => side("https://m.test/a", row, attr, scope, v);
    const sideB = side("https://m.test/b", "7-day backup retention", "backup retention", "free plan", "7 days");
    const ins = async (key: string, kind: string, note: string | null) =>
      (await d.sql<{ id: number }>`INSERT INTO hand_checks (site_id, pair_key, kind, note) VALUES (${site.id}, ${key}, ${kind}, ${note}) RETURNING id`)[0].id;
    // two clashes of one pair, worded differently, checked differently
    const c1 = await ins(oldKey(sideA("backup retention", "free", "3 days"), sideB), "confirm", null);
    const c2 = await ins(oldKey(sideA("retention period", "free plan", "3"), sideB), "not_clash", "other tier");
    // one clear check and one orphan with a different number
    const ok = await ins(oldKey(sideA("a", "b", "7 days"), sideB), "confirm", null);
    const dup = await ins(oldKey(sideA("zz", "yy", "7"), sideB), "confirm", "again");
    await d.exec(sqlOf());
    const rows = await d.sql<{ id: number; pair_key: string; kind: string }>`SELECT id, pair_key, kind FROM hand_checks ORDER BY id`;
    expect(rows).toHaveLength(4); // nothing deleted
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(c1)!.pair_key).toContain("#set aside");
    expect(byId.get(c2)!.pair_key).toContain("#set aside");
    expect(byId.get(ok)!.pair_key).not.toContain("#set aside");
    expect(byId.get(dup)!.pair_key).toContain("#set aside");
    const conflicts = await d.sql<{ kind: string; note: string }>`SELECT kind, note FROM hand_check_conflicts ORDER BY id`;
    expect(conflicts.map((c) => c.kind).sort()).toEqual(["confirm", "confirm", "not_clash"]);
    expect(conflicts.some((c) => c.note.includes("checked differently"))).toBe(true);
    expect(conflicts.some((c) => c.note.includes("same verdict as an earlier check"))).toBe(true);
    await d.close();
  }, 30000);
});

describe("migration 0017 keeps the side a fix is worded for, and keeps what a person checked", () => {
  const migrate = async (d: Db) => {
    const { readFileSync } = await import("node:fs");
    await d.exec(readFileSync("netlify/database/migrations/0017_pairs_ordered.sql", "utf8"));
  };
  it("a reversed pair with fix_side 'a' shows the fix under the same page after the migration", async () => {
    const d = await testDb();
    const t = await planTable(d);
    await d.sql`UPDATE clashes SET fix_text = 'Say 7 days.', fix_side = 'a' WHERE pair_id = ${t.pFree}`;
    const [before] = await store.listClashes(d, t.site).then((l) => l.filter((c) => c.pairId === t.pFree));
    const fixPage = before.a.url;
    // written the wrong way round by an old import: the same two facts swapped, so the fix, still under the billing page, is now side b
    await d.sql`ALTER TABLE pairs DROP CONSTRAINT pairs_ordered`;
    await d.sql`UPDATE pairs SET fact_a = fact_b, fact_b = fact_a WHERE id = ${t.pFree}`;
    await d.sql`UPDATE clashes SET fix_side = 'b' WHERE pair_id = ${t.pFree}`;
    await migrate(d);
    const [after] = (await store.listClashes(d, t.site)).filter((c) => c.pairId === t.pFree);
    expect(after.fixSide).toBe("a");
    expect((after.fixSide === "a" ? after.a : after.b).url).toBe(fixPage);
    await d.close();
  }, 30000);

  it("when both orders exist the checked one survives and takes the other's votes", async () => {
    const d = await testDb();
    const t = await planTable(d);
    await store.handCheck(d, t.free, { action: "confirm" });
    await d.sql`ALTER TABLE pairs DROP CONSTRAINT pairs_ordered`;
    const [pf] = await d.sql<{ fa: number; fb: number }>`SELECT fact_a AS fa, fact_b AS fb FROM pairs WHERE id = ${t.pFree}`;
    // the checked pair is the reversed one; its forward twin holds an unchecked clash with a vote of its own
    await d.sql`UPDATE pairs SET fact_a = ${pf.fb}, fact_b = ${pf.fa} WHERE id = ${t.pFree}`;
    const [twin] = await d.sql<{ id: number }>`INSERT INTO pairs (fact_a, fact_b, values_differ, kind, match_level, site_id) VALUES (${pf.fa}, ${pf.fb}, TRUE, 'differs', 'strict', ${t.site}) RETURNING id`;
    await d.sql`INSERT INTO clashes (pair_id, verdict, strength, agreeing, voted) VALUES (${twin.id}, 'red', '2of3', 2, 3)`;
    await d.sql`INSERT INTO votes (pair_id, model, same_fact, same_scope, conflict, reason) VALUES (${twin.id}, 'other-model', TRUE, TRUE, TRUE, 'x')`;
    await migrate(d);
    const rows = await d.sql<{ id: number; hand_checked: boolean }>`SELECT pr.id, c.hand_checked FROM pairs pr JOIN clashes c ON c.pair_id = pr.id WHERE pr.id IN (${t.pFree}, ${twin.id})`;
    expect(rows).toEqual([{ id: t.pFree, hand_checked: true }]);
    expect((await d.sql`SELECT model FROM votes WHERE pair_id = ${t.pFree}`).map((v) => (v as { model: string }).model)).toContain("other-model");
    expect((await d.sql`SELECT hand_checked FROM clashes WHERE hand_checked`).length).toBe(1);
    await d.close();
  }, 30000);

  it("can be run a second time without changing anything", async () => {
    const d = await testDb();
    const t = await planTable(d);
    await migrate(d);
    const rows = JSON.stringify(await d.sql`SELECT * FROM pairs ORDER BY id`);
    await migrate(d);
    expect(JSON.stringify(await d.sql`SELECT * FROM pairs ORDER BY id`)).toBe(rows);
    expect(t.site).toBeGreaterThan(0);
    await d.close();
  }, 30000);
});
