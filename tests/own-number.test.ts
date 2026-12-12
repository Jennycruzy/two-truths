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

  it("the same number and unit twice in one sentence: each fact takes the occurrence next to its own words, so each has its own check", async () => {
    const d = await testDb();
    const twice = "Free plan: 100 MB for logs and 100 MB for metrics";
    const t = await sharedNumber(d, twice, "Free plan: 60 MB for logs and 60 MB for metrics", ["100", "60"], [["logs size", "MB"], ["metrics size", "MB"]]);
    const places = await d.sql<{ attribute: string; value_pos: number; value_occ: number }>`SELECT attribute, value_pos, value_occ FROM facts WHERE quote = ${twice} ORDER BY id`;
    expect(places.map((p) => p.value_occ)).toEqual([0, 0]);
    expect(places[0].value_pos).toBe(twice.toLowerCase().indexOf("100 mb for logs") + 1);
    expect(places[1].value_pos).toBe(twice.toLowerCase().indexOf("100 mb for metrics") + 1);
    await store.handCheck(d, t.req, { action: "not_clash", note: "only this one" });
    expect((await t.list()).filter((c) => c.checkedNotClash)).toHaveLength(1);
    await d.close();
  }, 30000);

  it("two facts that fit one place equally are marked, and a check on one is never spread to the other", async () => {
    const d = await testDb();
    const same = "Free plan: 100 MB and 100 MB";
    const t = await sharedNumber(d, same, "Free plan: 60 MB and 60 MB", ["100", "60"], [["alpha size", "MB"], ["beta size", "MB"]]);
    const occ = await d.sql<{ value_occ: number }>`SELECT value_occ FROM facts WHERE quote = ${same} ORDER BY id`;
    expect(occ.map((o) => o.value_occ)).toEqual([-1, -1]);
    await store.handCheck(d, t.req, { action: "not_clash", note: "just this card" });
    expect((await t.list()).filter((c) => c.checkedNotClash)).toHaveLength(1);
    await d.close();
  }, 30000);

  it("a fact saved before positions were recorded gets one by code, and its old check is moved to its new key", async () => {
    const d = await testDb();
    const t = await sharedNumber(d);
    await store.handCheck(d, t.mb, { action: "confirm" });
    const keyNow = (await d.sql<{ pair_key: string }>`SELECT pair_key FROM hand_checks`)[0].pair_key;
    // as it was before: no positions, and a key made from the first place the number appears
    await d.sql`UPDATE facts SET value_pos = NULL, value_occ = NULL, pos_version = 0`;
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

describe("migration 0020 can be run again", () => {
  it("leave the pairs, the hand checks and their keys exactly as they were", async () => {
    const { readFileSync } = await import("node:fs");
    const d = await testDb();
    const t = await sharedNumber(d);
    await store.handCheck(d, t.req, { action: "not_clash", note: "different plan" });
    await store.handCheck(d, t.mb, { action: "confirm" });
    const snap = async () => JSON.stringify([await d.sql`SELECT * FROM pairs ORDER BY id`, await d.sql`SELECT pair_key, kind, note FROM hand_checks ORDER BY id`, await d.sql`SELECT id, value_pos, value_occ FROM facts ORDER BY id`, await d.sql`SELECT * FROM hand_check_conflicts`]);
    const before = await snap();
    for (let round = 0; round < 2; round++) {
      for (const f of ["0020_positions_batches"]) await d.exec(readFileSync(`netlify/database/migrations/${f}.sql`, "utf8"));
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


describe("the own occurrence is chosen by code from the text, never from the order the model listed its facts in", () => {
  const norm = (value: string, unit: string, attribute: string) => normaliseFactValue(value, unit, attribute)?.unit ?? null;
  const fact = (quote: string, attribute: string, value: string, unit: string, extra: Partial<Parameters<typeof placeFacts>[0][number]> = {}) => ({ quote, valueText: value, unit, unitNorm: norm(value, unit, attribute), attribute, ...extra });
  const at = (quote: string, needle: string) => quote.toLowerCase().indexOf(needle) + 1;
  const permutations = <T,>(xs: T[]): T[][] => (xs.length <= 1 ? [xs] : xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((r) => [x, ...r])));
  /** Places the facts in every order and checks each fact lands on the same place every time. */
  const stable = (facts: ReturnType<typeof fact>[], want: number[]) => {
    for (const order of permutations(facts.map((_, i) => i))) {
      const placed = placeFacts(order.map((i) => facts[i]));
      order.forEach((i, k) => expect(placed[k], `fact ${i} in order ${order}`).toEqual({ pos: want[i], occ: 0 }));
    }
  };

  it("GB and MB with the same number, listed either way round", () => {
    const q = "Bandwidth is 100 GB and storage is 100 MB";
    stable([fact(q, "bandwidth", "100", "GB"), fact(q, "storage", "100", "MB")], [at(q, "100 gb"), at(q, "100 mb")]);
  });
  it("100 ms against 100 s", () => {
    const q = "The timeout is 100 ms and the retention is 100 s";
    stable([fact(q, "timeout", "100", "ms"), fact(q, "retention", "100", "s")], [at(q, "100 ms"), at(q, "100 s")]);
  });
  it("100 sites against 100 s: a one-letter unit never matches the start of a word", () => {
    const q = "Free: 100 sites and a 100 s timeout";
    stable([fact(q, "sites", "100", "sites"), fact(q, "timeout", "100", "s")], [at(q, "100 sites"), at(q, "100 s timeout")]);
  });
  it("100 GB against 100 a month: the rate form has to match", () => {
    const q = "Storage is 100 GB, and 100 per month is the price";
    const f = [fact(q, "storage", "100", "GB"), fact(q, "price", "100", "per month")];
    stable(f, [at(q, "100 gb"), at(q, "100 per month")]);
    const g = [fact("Up to 100 GB per month of bandwidth and 100 GB of storage", "bandwidth per month", "100", "GB/month"), fact("Up to 100 GB per month of bandwidth and 100 GB of storage", "storage", "100", "GB")];
    const qq = "Up to 100 GB per month of bandwidth and 100 GB of storage";
    for (const order of permutations([0, 1])) {
      const placed = placeFacts(order.map((i) => g[i]));
      expect(placed[order.indexOf(0)]).toMatchObject({ pos: at(qq, "100 gb per month") });
    }
  });
  it("the Free and Pro cells of one row, in either order and with one of them missing", () => {
    const q = "Backup retention | 7 days | 7 days";
    const header = "Feature | Free | Pro";
    const free = fact(q, "backup retention", "7", "days", { scope: "Free plan", tableHeader: header });
    const pro = fact(q, "backup retention", "7", "days", { scope: "Pro plan", tableHeader: header });
    const first = q.toLowerCase().indexOf("7 days") + 1;
    const second = q.toLowerCase().lastIndexOf("7 days") + 1;
    stable([free, pro], [first, second]);
    expect(placeFacts([pro])[0]).toEqual({ pos: second, occ: 0 });
    expect(placeFacts([free])[0]).toEqual({ pos: first, occ: 0 });
  });
  it("prose: the occurrence nearest the fact's own words, in any order", () => {
    const q = "Free plan: 100 MB for logs and 100 MB for metrics";
    stable([fact(q, "logs size", "100", "MB"), fact(q, "metrics size", "100", "MB")], [at(q, "100 mb for logs"), at(q, "100 mb for metrics")]);
  });
  it("attack: random quotes with several numbers and units, facts in random order, always the same place per fact", () => {
    let seed = 11;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const units = ["MB", "GB", "ms", "s", "sites", "seats", "requests per minute", "days"];
    const words = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot"];
    for (let round = 0; round < 150; round++) {
      const parts = Array.from({ length: 2 + rnd(3) }, (_, i) => ({ unit: units[rnd(units.length)], word: words[i], n: rnd(3) === 0 ? "100" : String(100 + 7 * (i + 1)) }));
      const quote = parts.map((p) => `${p.word} ${p.n} ${p.unit}`).join(" and ");
      const facts = parts.map((p) => fact(quote, p.word, p.n, p.unit));
      const base = placeFacts(facts);
      const order = [...facts.keys()].sort(() => rnd(3) - 1);
      const shuffled = placeFacts(order.map((i) => facts[i]));
      order.forEach((i, k) => expect(shuffled[k], quote).toEqual(base[i]));
      // each fact sits on its own number
      parts.forEach((p, i) => { if (base[i].occ === 0) expect(quote.toLowerCase().slice(base[i].pos - 1).startsWith(p.n)).toBe(true); });
    }
  });
});

describe("clauses: a number takes the words of its own clause, subject first", () => {
  const norm = (value: string, unit: string, attribute: string) => normaliseFactValue(value, unit, attribute)?.unit ?? null;
  const fact = (quote: string, attribute: string, value: string, unit: string, extra: Partial<Parameters<typeof placeFacts>[0][number]> = {}) => ({ quote, valueText: value, unit, unitNorm: norm(value, unit, attribute), attribute, ...extra });
  const at = (quote: string, needle: string) => quote.toLowerCase().indexOf(needle) + 1;

  it("words that start the next clause do not count for the number before them", () => {
    const q = "Logs are kept 7 days, metrics 7 days";
    for (const order of [[0, 1], [1, 0]]) {
      const f = [fact(q, "logs retention", "7", "days"), fact(q, "metrics retention", "7", "days")];
      const placed = placeFacts(order.map((i) => f[i]));
      order.forEach((i, k) => expect(placed[k], `order ${order}`).toEqual({ pos: i === 0 ? at(q, "7 days,") : at(q, "7 days") + q.toLowerCase().slice(q.toLowerCase().indexOf("7 days,") + 7).indexOf("7 days") + 7, occ: 0 }));
    }
  });
  it("two clauses joined by while: the subject before each number wins", () => {
    const q = "Free keeps backups 7 days while Pro keeps snapshots 7 days";
    const placed = placeFacts([fact(q, "snapshots kept", "7", "days"), fact(q, "backups kept", "7", "days")]);
    expect(placed[0]).toEqual({ pos: q.toLowerCase().lastIndexOf("7 days") + 1, occ: 0 });
    expect(placed[1]).toEqual({ pos: q.toLowerCase().indexOf("7 days") + 1, occ: 0 });
  });
  it("attack: random two-clause sentences with one value, any order, each fact on its own clause", () => {
    let seed = 5;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const nouns = ["backups", "snapshots", "archives", "journals", "metrics", "traces"];
    const glue = [", ", "; ", " and ", " while ", " whereas ", ". "];
    for (let i = 0; i < 200; i++) {
      const a = nouns[rnd(3)];
      const b = nouns[3 + rnd(3)];
      const q = `${a} are kept 30 days${glue[rnd(glue.length)]}${b} are kept 30 days`;
      const fa = fact(q, `${a} kept`, "30", "days");
      const fb = fact(q, `${b} kept`, "30", "days");
      const [pa, pb] = placeFacts(rnd(2) ? [fa, fb] : [fb, fa]).map((x, k, all) => x);
      const swapped = placeFacts([fb, fa]);
      expect(placeFacts([fa, fb])[0], q).toEqual(swapped[1]);
      expect(placeFacts([fa, fb])[0].pos, q).toBeLessThan(placeFacts([fa, fb])[1].pos);
      expect(pa.occ + pb.occ).toBe(0);
    }
  });
  it("a column matches by whole header word: Pro is not Production", () => {
    const q = "Retention | 7 days | 7 days";
    const header = "Feature | Production | Pro";
    const pro = fact(q, "retention", "7", "days", { scope: "Pro plan", tableHeader: header });
    expect(placeFacts([pro])[0]).toEqual({ pos: q.toLowerCase().lastIndexOf("7 days") + 1, occ: 0 });
  });
  it("125k and 2M are found where they stand", () => {
    const q = "Free: 125k requests and 125 MB of storage";
    expect(placeFacts([fact(q, "requests", "125k", "requests")])[0].pos).toBe(at(q, "125k"));
    expect(placeFacts([fact(q, "storage", "125", "MB")])[0].pos).toBe(at(q, "125 mb"));
  });
});


describe("facts placed by older rules are placed again and their checks move with them", () => {
  it("a stale place is corrected for every fact, the check follows the new key, and nothing is deleted", async () => {
    const d = await testDb();
    const t = await sharedNumber(d);
    await store.handCheck(d, t.mb, { action: "not_clash", note: "kept" });
    const [{ k: keyNow }] = await d.sql<{ k: string }>`SELECT pair_key AS k FROM hand_checks`;
    const placesNow = JSON.stringify(await d.sql`SELECT id, value_pos, value_occ FROM facts ORDER BY id`);
    // placed by the earlier rules: a wrong place on every fact, and the check keyed by it
    await d.sql`UPDATE facts SET value_pos = value_pos + 1, pos_version = 1`;
    const [{ stale }] = await d.sql<{ stale: string }>`
      SELECT hand_check_key(hand_check_side4(pa.url, fa.quote, fa.value_text, fa.value_pos, fa.value_occ, fa.unit_norm, fa.attribute, fa.scope), hand_check_side4(pb.url, fb.quote, fb.value_text, fb.value_pos, fb.value_occ, fb.unit_norm, fb.attribute, fb.scope)) AS stale
      FROM pairs pr JOIN facts fa ON fa.id = pr.fact_a JOIN pages pa ON pa.id = fa.page_id JOIN facts fb ON fb.id = pr.fact_b JOIN pages pb ON pb.id = fb.page_id WHERE pr.id = ${t.mbPair}`;
    expect(stale).not.toBe(keyNow);
    await d.sql`UPDATE hand_checks SET pair_key = ${stale}`;
    expect(await store.backfillValuePositions(d)).toBeGreaterThan(0);
    expect(JSON.stringify(await d.sql`SELECT id, value_pos, value_occ FROM facts ORDER BY id`)).toBe(placesNow);
    const rows = await d.sql<{ pair_key: string; note: string }>`SELECT pair_key, note FROM hand_checks`;
    expect(rows).toEqual([{ pair_key: keyNow, note: "kept" }]);
    expect((await d.sql`SELECT 1 FROM pair_keys_before`).length).toBe(0);
    expect((await t.list()).find((c) => c.id === t.mb)).toMatchObject({ checkedNotClash: true });
    expect(await store.backfillValuePositions(d)).toBe(0);
    await d.close();
  }, 30000);
});

describe("migration 0023 can be run again", () => {
  it("leaves the facts, positions and hand checks exactly as they were", async () => {
    const { readFileSync } = await import("node:fs");
    const d = await testDb();
    const t = await sharedNumber(d);
    await store.handCheck(d, t.mb, { action: "not_clash", note: "n" });
    const snap = async () => JSON.stringify([await d.sql`SELECT id, value_pos, value_occ, pos_version FROM facts ORDER BY id`, await d.sql`SELECT pair_key, kind, note FROM hand_checks ORDER BY id`]);
    const before = await snap();
    await d.exec(readFileSync("netlify/database/migrations/0023_position_version_call_batch.sql", "utf8"));
    expect(await snap()).toBe(before);
    await d.close();
  }, 30000);
});

describe("the fact's own words in its own clause decide, and a number is never split", () => {
  const norm = (value: string, unit: string, attribute: string) => normaliseFactValue(value, unit, attribute)?.unit ?? null;
  const fact = (quote: string, attribute: string, value: string, unit: string, extra: Partial<Parameters<typeof placeFacts>[0][number]> = {}) => ({ quote, valueText: value, unit, unitNorm: norm(value, unit, attribute), attribute, ...extra });
  const nth = (q: string, needle: string, n: number) => { let i = -1; for (let k = 0; k <= n; k++) i = q.toLowerCase().indexOf(needle, i + 1); return i + 1; };
  const both = (a: ReturnType<typeof fact>, b: ReturnType<typeof fact>, pa: number, pb: number) => {
    expect(placeFacts([a, b])).toEqual([{ pos: pa, occ: 0 }, { pos: pb, occ: 0 }]);
    expect(placeFacts([b, a])).toEqual([{ pos: pb, occ: 0 }, { pos: pa, occ: 0 }]);
  };

  it("a sentence-initial subject does not take the first number from the second clause's own attribute", () => {
    const q = "The limit is 10 seconds for synchronous functions. It is 10 seconds for scheduled functions too.";
    both(fact(q, "synchronous function timeout", "10", "seconds", { subject: "The limit" }), fact(q, "scheduled function timeout", "10", "seconds", { subject: "The limit" }), nth(q, "10 seconds", 0), nth(q, "10 seconds", 1));
  });
  it("a shared subject label carries no weight: logs and metrics under Free plan", () => {
    const q = "Free plan: 100 MB for logs and 100 MB for metrics";
    both(fact(q, "logs", "100", "MB", { subject: "Free plan" }), fact(q, "metrics", "100", "MB", { subject: "Free plan" }), nth(q, "100 mb", 0), nth(q, "100 mb", 1));
  });
  it("bandwidth and storage in one sentence, in either order", () => {
    const q = "Netlify gives 100 GB of bandwidth and 100 GB of storage";
    both(fact(q, "bandwidth", "100", "GB", { subject: "Netlify" }), fact(q, "storage", "100", "GB", { subject: "Netlify" }), nth(q, "100 gb", 0), nth(q, "100 gb", 1));
  });
  it("125k and 125,000: the comma inside a number is not a clause boundary, and the number is found as the fact wrote it", () => {
    const q = "Free: 125k requests and 125,000 requests on Pro";
    both(fact(q, "requests", "125k", "requests", { scope: "Free" }), fact(q, "requests", "125,000", "requests", { scope: "Pro" }), nth(q, "125k", 0), nth(q, "125,000", 0));
  });
  it("a decimal such as 2.5 does not end a clause", () => {
    const q = "Logs keep 2.5 days of data, metrics keep 2.5 days of data";
    both(fact(q, "logs", "2.5", "days"), fact(q, "metrics", "2.5", "days"), nth(q, "2.5", 0), nth(q, "2.5", 1));
  });
  it("Free and Pro columns settle by whole header word: scope Free under Free plan, Pro under Pro plan", () => {
    const q = "Retention | 7 days | 7 days | 7 days";
    const header = "Feature | Free plan | Production plan | Pro plan";
    const free = fact(q, "retention", "7", "days", { scope: "Free", tableHeader: header });
    const pro = fact(q, "retention", "7", "days", { scope: "Pro", tableHeader: header });
    expect(placeFacts([free])[0]).toEqual({ pos: nth(q, "7 days", 0), occ: 0 });
    expect(placeFacts([pro])[0]).toEqual({ pos: nth(q, "7 days", 2), occ: 0 });
  });
  it("two facts nothing separates stay marked", () => {
    const q = "Free plan: 100 MB and 100 MB";
    expect(placeFacts([fact(q, "alpha", "100", "MB", { scope: "Free plan" })])[0].occ).toBe(-1);
  });
  it("attack: random sentences, a shared subject up front, two clauses with their own attribute word, numbers with commas and decimals", () => {
    let seed = 99;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const nums = ["10", "2.5", "1,000", "125,000", "30"];
    const things = ["synchronous", "scheduled", "background", "interactive", "metrics", "traces"];
    const glue = [", and ", "; ", ". It is ", " and ", " while ", ", but "];
    for (let i = 0; i < 300; i++) {
      const n = nums[rnd(nums.length)];
      const a = things[rnd(3)];
      const b = things[3 + rnd(3)];
      const q = `The limit is ${n} seconds for ${a} functions${glue[rnd(glue.length)]}${n} seconds for ${b} functions too`;
      const fa = fact(q, `${a} function timeout`, n, "seconds", { subject: "The limit" });
      const fb = fact(q, `${b} function timeout`, n, "seconds", { subject: "The limit" });
      const first = q.indexOf(n) + 1;
      const second = q.lastIndexOf(n) + 1;
      both(fa, fb, first, second);
    }
  });
});

describe("a ruling is never left under a key nothing matches", () => {
  it("when its new key already holds a different ruling, both stay and the meeting is listed", async () => {
    const d = await testDb();
    const t = await sharedNumber(d);
    await store.handCheck(d, t.mb, { action: "not_clash", note: "ruled out" });
    const [{ k: keyNow }] = await d.sql<{ k: string }>`SELECT pair_key AS k FROM hand_checks`;
    await d.sql`UPDATE facts SET value_pos = value_pos + 1, pos_version = 1`;
    const [{ stale }] = await d.sql<{ stale: string }>`
      SELECT hand_check_key(hand_check_side4(pa.url, fa.quote, fa.value_text, fa.value_pos, fa.value_occ, fa.unit_norm, fa.attribute, fa.scope), hand_check_side4(pb.url, fb.quote, fb.value_text, fb.value_pos, fb.value_occ, fb.unit_norm, fb.attribute, fb.scope)) AS stale
      FROM pairs pr JOIN facts fa ON fa.id = pr.fact_a JOIN pages pa ON pa.id = fa.page_id JOIN facts fb ON fb.id = pr.fact_b JOIN pages pb ON pb.id = fb.page_id WHERE pr.id = ${t.mbPair}`;
    // the old key holds the ruling out; the new key already holds a confirmation
    await d.sql`UPDATE hand_checks SET pair_key = ${stale}`;
    await d.sql`INSERT INTO hand_checks (site_id, pair_key, kind) VALUES (${t.site}, ${keyNow}, 'confirm')`;
    await store.backfillValuePositions(d);
    const rows = await d.sql<{ pair_key: string; kind: string }>`SELECT pair_key, kind FROM hand_checks`;
    // both rulings stay: the arriving one under its old key, and the meeting is listed
    expect(rows.map((r) => r.kind).sort()).toEqual(["confirm", "not_clash"]);
    expect(rows.find((r) => r.kind === "confirm")!.pair_key).toBe(keyNow);
    const conflicts = await d.sql<{ kind: string; pair_key: string }>`SELECT kind, pair_key FROM hand_check_conflicts`;
    expect(conflicts).toEqual([{ kind: "not_clash", pair_key: keyNow }]);
    await d.close();
  }, 30000);
  it("a ruling that moved is the one the card reads, and facts are placed again once per version", async () => {
    const d = await testDb();
    const t = await sharedNumber(d);
    await store.handCheck(d, t.mb, { action: "not_clash", note: "x" });
    await d.sql`UPDATE facts SET pos_version = 2`;
    expect(await store.backfillValuePositions(d)).toBeGreaterThan(0);
    expect(await store.backfillValuePositions(d)).toBe(0);
    expect((await t.list()).find((c) => c.id === t.mb)).toMatchObject({ checkedNotClash: true });
    expect((await d.sql`SELECT 1 FROM hand_checks`).length).toBe(1);
    await d.close();
  }, 30000);
});

describe("subject words that name the clause come before an attribute word that stands in one clause", () => {
  const norm = (value: string, unit: string, attribute: string) => normaliseFactValue(value, unit, attribute)?.unit ?? null;
  const fact = (quote: string, attribute: string, value: string, unit: string, extra: Partial<Parameters<typeof placeFacts>[0][number]> = {}) => ({ quote, valueText: value, unit, unitNorm: norm(value, unit, attribute), attribute, ...extra });
  const nth = (q: string, needle: string, n: number) => { let i = -1; for (let k = 0; k <= n; k++) i = q.toLowerCase().indexOf(needle, i + 1); return i + 1; };

  it("Synchronous and scheduled functions with a generic attribute word in one clause", () => {
    const q = "Synchronous functions have a 10 second limit, and scheduled functions run for 10 seconds";
    const sync = fact(q, "execution limit", "10", "second", { subject: "Synchronous functions" });
    const sched = fact(q, "execution limit", "10", "seconds", { subject: "Scheduled functions" });
    for (const order of [[sync, sched], [sched, sync]]) {
      const placed = placeFacts(order);
      const at = (f: typeof sync) => placed[order.indexOf(f)];
      expect(at(sync)).toEqual({ pos: nth(q, "10 second", 0), occ: 0 });
      expect(at(sched)).toEqual({ pos: nth(q, "10 seconds", 0) > 0 ? q.toLowerCase().lastIndexOf("10 seconds") + 1 : 0, occ: 0 });
    }
  });
  it("a non-generic attribute word in one clause cannot override a subject that names the other clause: marked ambiguous", () => {
    const q = "Synchronous functions have a 10 second ceiling, and scheduled functions run for 10 seconds";
    const sched = fact(q, "ceiling", "10", "seconds", { subject: "Scheduled functions" });
    const [p] = placeFacts([sched]);
    expect(p.occ).toBe(-1);
  });
  it("the sentence-initial subject of the whole sentence does not decide against the attribute", () => {
    const q = "The limit is 10 seconds for synchronous functions. It is 10 seconds for scheduled functions too.";
    const placed = placeFacts([fact(q, "scheduled function timeout", "10", "seconds", { subject: "The limit" }), fact(q, "synchronous function timeout", "10", "seconds", { subject: "The limit" })]);
    expect(placed).toEqual([{ pos: q.toLowerCase().lastIndexOf("10 seconds") + 1, occ: 0 }, { pos: q.toLowerCase().indexOf("10 seconds") + 1, occ: 0 }]);
  });
});

describe("whole words only in a clause", () => {
  const norm = (value: string, unit: string, attribute: string) => normaliseFactValue(value, unit, attribute)?.unit ?? null;
  it("scope Pro does not settle on the clause that says production", () => {
    const q = "Deploy previews are kept for 30 days, and production deploys are kept for 30 days";
    const f = { quote: q, valueText: "30", unit: "days", unitNorm: norm("30", "days", "retention"), attribute: "retention", subject: "Deploys", scope: "Pro" };
    const [p] = placeFacts([f]);
    expect(p.occ).toBe(-1);
  });
  it("a plural in the text still finds the singular word of the fact", () => {
    const q = "Logs are kept 7 days, metrics are kept 7 days";
    const f = { quote: q, valueText: "7", unit: "days", unitNorm: norm("7", "days", "metric retention"), attribute: "metric retention" };
    expect(placeFacts([f])[0]).toEqual({ pos: q.toLowerCase().lastIndexOf("7 days") + 1, occ: 0 });
  });
});

describe("the hand-check move can be stopped at any step and finished by the next run", () => {
  const rows = (d: Awaited<ReturnType<typeof testDb>>) => d.sql<{ pair_key: string; kind: string; note: string }>`SELECT pair_key, kind, note FROM hand_checks ORDER BY note`;

  it("a swap of two checks lands each on its own pair", async () => {
    const { d, k1, k2 } = await swapped();
    await store.backfillValuePositions(d);
    expect(await rows(d)).toEqual([{ pair_key: k1, kind: "confirm", note: "for one" }, { pair_key: k2, kind: "not_clash", note: "for two" }]);
    expect((await d.sql`SELECT 1 FROM pair_keys_before`).length + (await d.sql`SELECT 1 FROM hand_check_plan`).length).toBe(0);
    await d.close();
  }, 60000);

  for (const stop of ["plan", "park", "duplicates", "move", "copies", "conflicts"]) {
    it(`a run stopped after the ${stop} step is finished by the next one, with every ruling in place`, async () => {
      const { d, k1, k2 } = await swapped();
      await expect(store.backfillValuePositions(d, { afterStep: (s) => { if (s === stop) throw new Error("crash"); } })).rejects.toThrow("crash");
      await store.backfillValuePositions(d);
      expect(await rows(d)).toEqual([{ pair_key: k1, kind: "confirm", note: "for one" }, { pair_key: k2, kind: "not_clash", note: "for two" }]);
      // a third run changes nothing
      await store.backfillValuePositions(d);
      expect(await rows(d)).toEqual([{ pair_key: k1, kind: "confirm", note: "for one" }, { pair_key: k2, kind: "not_clash", note: "for two" }]);
      expect((await d.sql`SELECT 1 FROM hand_check_plan`).length).toBe(0);
      await d.close();
    }, 60000);
  }

  it("a run stopped twice in a row (after park, then after move) still ends right", async () => {
    const { d, k1, k2 } = await swapped();
    await expect(store.backfillValuePositions(d, { afterStep: (s) => { if (s === "park") throw new Error("crash"); } })).rejects.toThrow("crash");
    await expect(store.backfillValuePositions(d, { afterStep: (s) => { if (s === "move") throw new Error("crash"); } })).rejects.toThrow("crash");
    await store.backfillValuePositions(d);
    expect(await rows(d)).toEqual([{ pair_key: k1, kind: "confirm", note: "for one" }, { pair_key: k2, kind: "not_clash", note: "for two" }]);
    await d.close();
  }, 60000);
});

describe("migration 0025 can be run again", () => {
  it("leaves a plan in place", async () => {
    const { readFileSync } = await import("node:fs");
    const d = await testDb();
    await d.sql`INSERT INTO sites (domain, source, base_url) VALUES ('a.test', 'llms', 'https://a.test')`;
    await d.sql`INSERT INTO hand_check_plan (op, id, site_id, key) VALUES ('move', 1, 1, 'k')`;
    await d.exec(readFileSync("netlify/database/migrations/0025_hand_check_plan.sql", "utf8"));
    expect((await d.sql`SELECT * FROM hand_check_plan`).length).toBe(1);
    await d.close();
  }, 30000);
});

/** A real swap: pair one's old key is pair two's new key and the reverse. */
  async function swapped() {
  const d = await testDb();
  const t = await sharedNumber(d);
  const key = async (pairId: number) => (await d.sql<{ k: string }>`
    SELECT hand_check_key(hand_check_side4(pa.url, fa.quote, fa.value_text, fa.value_pos, fa.value_occ, fa.unit_norm, fa.attribute, fa.scope), hand_check_side4(pb.url, fb.quote, fb.value_text, fb.value_pos, fb.value_occ, fb.unit_norm, fb.attribute, fb.scope)) AS k
    FROM pairs pr JOIN facts fa ON fa.id = pr.fact_a JOIN pages pa ON pa.id = fa.page_id JOIN facts fb ON fb.id = pr.fact_b JOIN pages pb ON pb.id = fb.page_id WHERE pr.id = ${pairId}`)[0].k;
  const [k1, k2] = [await key(t.reqPair), await key(t.mbPair)];
  await d.sql`UPDATE facts SET pos_version = 0`;
  // before: pair one had the key pair two has now and the reverse; the checks sit under those keys
  await d.sql`INSERT INTO pair_keys_before (pair_id, site_id, k) VALUES (${t.reqPair}, ${t.site}, ${k2}), (${t.mbPair}, ${t.site}, ${k1})`;
  await d.sql`INSERT INTO hand_checks (site_id, pair_key, kind, note) VALUES (${t.site}, ${k2}, 'confirm', 'for one'), (${t.site}, ${k1}, 'not_clash', 'for two')`;
  return { d, k1, k2 };
}

describe("a plan that was stopped never fails the next run", () => {
  it("a destination taken by a newer check keeps both rulings and lists the meeting, without failing", async () => {
    const { d, k1 } = await swapped();
    await expect(store.backfillValuePositions(d, { afterStep: (s) => { if (s === "park") throw new Error("crash"); } })).rejects.toThrow("crash");
    await d.sql`INSERT INTO hand_checks (site_id, pair_key, kind, note) SELECT site_id, ${k1}, 'not_clash', 'newer' FROM hand_checks LIMIT 1`;
    await store.backfillValuePositions(d);
    const all = await d.sql<{ note: string }>`SELECT note FROM hand_checks ORDER BY note`;
    expect(all.map((r) => r.note)).toEqual(["for one", "for two", "newer"]);
    expect((await d.sql`SELECT 1 FROM hand_check_conflicts`).length).toBeGreaterThan(0);
    expect((await d.sql`SELECT 1 FROM hand_check_plan`).length).toBe(0);
    await store.backfillValuePositions(d);
    expect((await d.sql`SELECT 1 FROM hand_checks`).length).toBe(3);
    await d.close();
  }, 60000);

  it("a planned duplicate that was ruled again since is not removed", async () => {
    const d = await testDb();
    const t = await sharedNumber(d);
    const [c] = await d.sql<{ id: number }>`INSERT INTO hand_checks (site_id, pair_key, kind, note) VALUES (${t.site}, 'some key', 'not_clash', 'ruled again') RETURNING id`;
    await d.sql`INSERT INTO hand_check_plan (op, id, site_id, key, kind) VALUES ('duplicate', ${c.id}, ${t.site}, '', 'confirm')`;
    await store.backfillValuePositions(d);
    expect((await d.sql<{ note: string }>`SELECT note FROM hand_checks`).map((r) => r.note)).toEqual(["ruled again"]);
    await d.sql`INSERT INTO hand_check_plan (op, id, site_id, key, kind) VALUES ('duplicate', ${c.id}, ${t.site}, '', 'not_clash')`;
    await store.backfillValuePositions(d);
    expect((await d.sql`SELECT 1 FROM hand_checks`).length).toBe(0);
    await d.close();
  }, 60000);
});

describe("plural forms of a word", () => {
  const norm = (v: string, u: string, a: string) => normaliseFactValue(v, u, a)?.unit ?? null;
  for (const [word, plural] of [["process", "processes"], ["policy", "policies"], ["access", "accesses"], ["function", "functions"]]) {
    it(`${word} finds ${plural} and ${plural} finds ${word}`, () => {
      for (const [attr, text] of [[word, plural], [plural, word]]) {
        const q = `The ${text} run 10 seconds, and scheduled jobs run 10 seconds`;
        const f = { quote: q, valueText: "10", unit: "seconds", unitNorm: norm("10", "seconds", attr), attribute: `${attr} runtime` };
        expect(placeFacts([f])[0], `${attr} in ${q}`).toEqual({ pos: q.toLowerCase().indexOf("10 seconds") + 1, occ: 0 });
      }
    });
  }
});
