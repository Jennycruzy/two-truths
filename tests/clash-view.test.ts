import { describe, expect, it } from "vitest";
import { cardState, groupHeadline, groupReds, notClashNote, oneFact } from "../src/lib/clash-view.ts";
import type { ClashSide, ClashView } from "../src/lib/store.ts";

describe("oneFact", () => {
  it("cuts a table row down to row label, column header and cell", () => {
    const r = oneFact("On-schedule backup retention | 3 days | 7 days | 30 days | 30 days", "Feature | Free | Personal | Pro | Enterprise", "3 days", "Free plan");
    expect(r.line).toBe("On-schedule backup retention · Free: 3 days");
    expect(r.whole).toBe("On-schedule backup retention | 3 days | 7 days | 30 days | 30 days");
  });
  it("uses the scope to pick the column when a value repeats across columns", () => {
    const r = oneFact("Retention | 30 days | 30 days | 90 days", "Feature | Pro | Business | Enterprise", "30 days", "Business plan");
    expect(r.line).toBe("Retention · Business: 30 days");
  });
  it("shows a row without a header as label and cell", () => {
    expect(oneFact("Free | 3 days | Backup of the most recent deploy only", null, "3 days", null).line).toBe("Free: 3 days");
  });
  it("leaves a quote that is not a row as it is", () => {
    expect(oneFact("3 databases, 20 active branches, 7-day backup retention", null, "7", "Free plan")).toEqual({ line: "3 databases, 20 active branches, 7-day backup retention", whole: null, columns: null });
    expect(oneFact("Free | 3 days", "Plan | Retention", "3 days", null).whole).toBeNull();
  });
  it("never shows a figure that is not in the row", () => {
    const r = oneFact("A | 1 | 2 | 3", "x | a | b | c", "9", null);
    expect(r).toEqual({ line: "A | 1 | 2 | 3", whole: null, columns: "x | a | b | c" });
  });
});

const side = (url: string, quote: string, value: string, unit = "days"): ClashSide => ({ url, title: url, quote, tableHeader: null, scope: "Free plan", value, unit });
let n = 0;
const clash = (a: ClashSide, b: ClashSide, over: Partial<ClashView> = {}): ClashView => ({
  id: ++n, pairId: n, verdict: "red", strength: "3of3", agreeing: 3, voted: 3, level: "strict", handChecked: false, handCheckedAt: null, checkedNotClash: false,
  checkNote: null, greyNote: null, escalated: false, fixText: null, fixSide: "b", subject: "Netlify Database", attribute: "backup retention", a, b, votes: [], ...over,
});

describe("groupReds", () => {
  const backup = side("https://x/backup", "Free | 3 days | note", "3 days", "");
  const billing = side("https://x/billing", "On-schedule backup retention | 3 days | 7 days", "3 days", "");
  const plans = side("https://x/plans", "7-day backup retention", "7 days", "");

  it("shows one card for two pages that say 3 days against one page that says 7 days", () => {
    const groups = groupReds([clash(backup, plans), clash(billing, plans, { agreeing: 2 })]);
    expect(groups).toHaveLength(1);
    expect(groups[0].members).toHaveLength(2);
    expect(groups[0].majority.map((s) => s.url)).toEqual(["https://x/backup", "https://x/billing"]);
    expect(groups[0].minority.map((s) => s.url)).toEqual(["https://x/plans"]);
    expect(groupHeadline(groups[0])).toBe("2 pages say 3 days · 1 page says 7 days");
    expect(groups[0].lead.agreeing).toBe(3);
  });
  it("keeps unrelated cards apart", () => {
    const other = clash(side("https://x/p", "RUM | 24 hours", "24 hours", ""), side("https://x/q", "7 days of RUM", "7 days", ""));
    expect(groupReds([clash(backup, plans), other])).toHaveLength(2);
  });
  it("does not group cards whose other side has a different value", () => {
    const eight = side("https://x/billing", "row | 8 days", "8 days", "");
    expect(groupReds([clash(backup, plans), clash(eight, plans)])).toHaveLength(2);
  });
  it("leaves grey cards out", () => {
    expect(groupReds([clash(backup, plans, { verdict: "grey", strength: null })])).toEqual([]);
  });
  it("reads a single card the same way", () => {
    const g = groupReds([clash(backup, plans)]);
    expect(groupHeadline(g[0])).toBe("1 page says 3 days · 1 page says 7 days");
  });
});

describe("cardState", () => {
  const base = { verdict: "red" as const, handChecked: false, checkedNotClash: false };
  it("is awaiting hand check on a saved edition and full red on a live scan", () => {
    expect(cardState(base, true)).toBe("awaiting");
    expect(cardState(base, false)).toBe("red");
  });
  it("is checked once a person confirmed it, on either kind of scan", () => {
    expect(cardState({ ...base, handChecked: true }, true)).toBe("checked");
    expect(cardState({ ...base, handChecked: true }, false)).toBe("checked");
  });
  it("is grey when the jury said grey, and not_clash when a person ruled it out", () => {
    expect(cardState({ ...base, verdict: "grey" }, true)).toBe("grey");
    expect(cardState({ verdict: "grey", handChecked: false, checkedNotClash: true }, true)).toBe("not_clash");
  });
  it("words the note a person left", () => {
    expect(notClashNote("a base amount and its upgrade options")).toBe("checked by hand: not a clash — a base amount and its upgrade options");
  });
});

describe("rule: red cards group by the fact on a shared side, whatever the model called things", () => {
  const norm = (days: number) => ({ valueNorm: days * 86400, unitNorm: "s" });
  const mk = (url: string, quote: string, value: string, days: number, scope = "Free plan"): ClashSide => ({ ...side(url, quote, value), scope, ...norm(days) });
  const backup = { ...mk("https://x/backup", "Free | 3 days | Backup of the most recent deploy only", "3", 3), factId: 101 };
  const billing = { ...mk("https://x/billing", "On-schedule backup retention | 3 days | 7 days | 30 days", "3 days", 3, "free"), factId: 102 };
  const plans = { ...mk("https://x/plans", "7-day backup retention", "7", 7, ""), factId: 103 };
  const permutations = <T,>(xs: T[]): T[][] => (xs.length <= 1 ? [xs] : xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((r) => [x, ...r])));

  it("gives one card, 2 pages say 3 days and 1 page says 7 days, for the Netlify backup facts in every order, every side swap and every wording", () => {
    const wordings = [
      { subject: "Netlify Database", attribute: "backup retention" },
      { subject: "Database", attribute: "how long backups are kept" },
      { subject: "netlify db", attribute: "on-schedule backup retention" },
    ];
    for (const swap1 of [false, true]) for (const swap2 of [false, true]) for (const w1 of wordings) for (const w2 of wordings) {
      const c1 = swap1 ? clash(plans, backup, w1) : clash(backup, plans, w1);
      const c2 = swap2 ? clash(plans, billing, { ...w2, agreeing: 2 }) : clash(billing, plans, { ...w2, agreeing: 2 });
      for (const order of permutations([c1, c2])) {
        const groups = groupReds(order);
        expect(groups, JSON.stringify([swap1, swap2, w1, w2])).toHaveLength(1);
        expect(groupHeadline(groups[0])).toBe("2 pages say 3 days · 1 page says 7 days");
      }
    }
  });
  it("groups the same value written in another unit, because code reads both as the same number", () => {
    const hours = { ...billing, value: "72", unit: "hours", ...norm(3) };
    expect(groupReds([clash(backup, plans), clash(hours, plans)])).toHaveLength(1);
  });
  it("does not group cards whose other side carries a different value, or whose shared side is a different fact on the same quote", () => {
    const thirty = { ...mk("https://x/plans", "7-day backup retention", "30", 30), factId: 104 };
    expect(groupReds([clash(backup, plans), clash(billing, thirty)])).toHaveLength(2);
    const proCell = { ...billing, factId: 105, value: "30 days", ...norm(30) };
    expect(groupReds([clash(billing, plans), clash(proCell, plans)])).toHaveLength(2);
  });
  it("leaves two pages with the same number but different quotes as separate sides, and an unrelated third card alone", () => {
    const other = { ...mk("https://x/other", "Logs are kept 14 days", "14", 14), factId: 106 };
    const groups = groupReds([clash(backup, plans), clash(billing, plans), clash(other, plans, { attribute: "log retention" })]);
    expect(groups.map((g) => g.members.length).sort()).toEqual([1, 2]);
  });
});

describe("rule: cards share a side only when they share the very same fact row", () => {
  const mk = (id: number, url: string, quote: string, value: string, days: number): ClashSide => ({ ...side(url, quote, value), factId: id, valueNorm: days * 86400, unitNorm: "s" });

  it("does not merge logs and metrics that are kept for the same time in one sentence, when each is set against its own page", () => {
    const quote = "Logs and metrics are both kept 7 days";
    const logs = mk(1, "https://x/obs", quote, "7", 7);
    const metrics = mk(2, "https://x/obs", quote, "7", 7);
    const pageA = mk(3, "https://x/a", "Logs are kept 3 days", "3", 3);
    const pageB = mk(4, "https://x/b", "Metrics are kept 3 days", "3", 3);
    for (const swap of [false, true]) {
      const c1 = swap ? clash(pageA, logs) : clash(logs, pageA);
      const c2 = swap ? clash(pageB, metrics) : clash(metrics, pageB);
      expect(groupReds([c1, c2])).toHaveLength(2);
      expect(groupReds([c2, c1])).toHaveLength(2);
    }
  });

  it("does not merge the Free and Pro cells of one table row, each set against its own page", () => {
    const row = "Backup retention | 7 days | 7 days";
    const free = mk(11, "https://x/plans", row, "7", 7);
    const pro = mk(12, "https://x/plans", row, "7", 7);
    const guideFree = mk(13, "https://x/guide-free", "Free keeps backups 3 days", "3", 3);
    const guidePro = mk(14, "https://x/guide-pro", "Pro keeps backups 3 days", "3", 3);
    expect(groupReds([clash(free, guideFree), clash(pro, guidePro)])).toHaveLength(2);
  });

  it("still makes one card of two pages against one shared fact, and 3 days against 72 hours is the same value", () => {
    const plans = mk(21, "https://x/plans", "7-day backup retention", "7", 7);
    const a = mk(22, "https://x/a", "Backups 3 days", "3", 3);
    const b = { ...mk(23, "https://x/b", "Backups 72 hours", "72", 3), unit: "hours" };
    const groups = groupReds([clash(a, plans), clash(plans, b)]);
    expect(groups).toHaveLength(1);
    expect(groups[0].members).toHaveLength(2);
  });

  it("keeps two clashes that share a fact but disagree about the other value apart", () => {
    const plans = mk(31, "https://x/plans", "7-day backup retention", "7", 7);
    expect(groupReds([clash(mk(32, "https://x/a", "3 days", "3", 3), plans), clash(mk(33, "https://x/b", "30 days", "30", 30), plans)])).toHaveLength(2);
  });

  it("builds the fact id of each side from the database row, so a copy that renumbers rows still groups the same way", async () => {
    const { testDb } = await import("./helpers/db.ts");
    const store = await import("../src/lib/store.ts");
    const d = await testDb();
    const [site] = await d.sql<{ id: number }>`INSERT INTO sites (domain, source, base_url) VALUES ('t.test', 'llms', 'https://t.test') RETURNING id`;
    const pg = async (u: string) => (await d.sql<{ id: number }>`INSERT INTO pages (site_id, url, status, sha256, title) VALUES (${site.id}, ${u}, 'read', ${"s" + u}, 'T') RETURNING id`)[0].id;
    const fact = async (page: number, quote: string, v: string, off: number) => (await d.sql<{ id: number }>`INSERT INTO facts (page_id, page_sha, subject, attribute, quote, quote_offset, model, value_text, qualifier, dimension, unit_norm, value_norm) VALUES (${page}, ${"s" + page}, 'S', 'backup', ${quote}, ${off}, 'm', ${v}, 'exact', 'time', 's', ${Number(v) * 86400}) RETURNING id`)[0].id;
    const [p1, p2, p3] = [await pg("https://t.test/1"), await pg("https://t.test/2"), await pg("https://t.test/3")];
    const f7 = await fact(p1, "7-day backup retention", "7", 0);
    const f3a = await fact(p2, "Backups 3 days", "3", 0);
    const f3b = await fact(p3, "Backups three days", "3", 0);
    for (const [x, y] of [[f7, f3a], [f7, f3b]]) {
      const [pr] = await d.sql<{ id: number }>`INSERT INTO pairs (fact_a, fact_b, values_differ, kind, match_level, site_id) VALUES (${Math.min(x, y)}, ${Math.max(x, y)}, TRUE, 'differs', 'strict', ${site.id}) RETURNING id`;
      await store.saveClash(d, pr.id, { verdict: "red", strength: "3of3", agreeing: 3, voted: 3 }, null);
    }
    const list = await store.listClashes(d, site.id);
    expect(list.flatMap((c) => [c.a.factId, c.b.factId]).sort()).toEqual([f7, f7, f3a, f3b].sort());
    expect(groupReds(list)).toHaveLength(1);
    await d.close();
  }, 60000);
});
