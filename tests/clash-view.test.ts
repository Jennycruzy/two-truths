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
    expect(oneFact("3 databases, 20 active branches, 7-day backup retention", null, "7", "Free plan")).toEqual({ line: "3 databases, 20 active branches, 7-day backup retention", whole: null });
    expect(oneFact("Free | 3 days", "Plan | Retention", "3 days", null).whole).toBeNull();
  });
  it("never shows a figure that is not in the row", () => {
    const r = oneFact("A | 1 | 2 | 3", "x | a | b | c", "9", null);
    expect(r).toEqual({ line: "A | 1 | 2 | 3", whole: null });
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

describe("rule: cards are one thing only when they are about the same attribute of the same subject", () => {
  const backup = side("https://x/backup", "Free | 3 days | note", "3 days", "");
  const plans = side("https://x/plans", "7-day backup retention", "7 days", "");
  const billing = side("https://x/billing", "On-schedule backup retention | 3 days | 7 days", "3 days", "");
  it("does not group cards whose attribute differs, even when a side and a value match", () => {
    expect(groupReds([clash(backup, plans), clash(billing, plans, { attribute: "log retention" })])).toHaveLength(2);
  });
  it("does not group cards whose subject differs", () => {
    expect(groupReds([clash(backup, plans), clash(billing, plans, { subject: "Netlify Blobs" })])).toHaveLength(2);
  });
  it("still groups cards with the same subject and attribute in other letter case", () => {
    expect(groupReds([clash(backup, plans), clash(billing, plans, { attribute: "Backup Retention", subject: "netlify database" })])).toHaveLength(1);
  });
});
