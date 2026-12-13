import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fixOptions, sideLine } from "../src/lib/clash-view.ts";
import { clashJson, clashMarkdown } from "../src/lib/agent-view.ts";
import type { ClashSide, ClashView } from "../src/lib/store.ts";

const side = (o: Partial<ClashSide>): ClashSide => ({ url: "https://d.test/x", title: "Page", quote: "", tableHeader: null, scope: null, value: null, unit: null, ...o });

const backups = {
  a: side({ title: "Backup and recovery", url: "https://d.test/backup", quote: "Free | 3 days | Backup of the most recently published deploy only", tableHeader: "Plan | On-schedule backup retention | On-publish backup retention", scope: "Free", value: "3", unit: "days" }),
  b: side({ title: "Credit-based pricing plans", url: "https://d.test/plans", quote: "3 databases, 20 active branches, 7-day backup retention", tableHeader: "Feature | Free | Personal | Pro", scope: "Free plan", value: "7", unit: "days" }),
};
const rum = {
  a: side({ title: "Credit-based pricing plans", url: "https://d.test/plans", quote: "Available for past 24 hours", tableHeader: "Feature | Free | Personal | Pro", scope: "Personal plan", value: "24", unit: "hours" }),
  b: side({ title: "Real User Monitoring", url: "https://d.test/rum", quote: "if you have a Personal Credit-based pricing plan, then you get 7 days of Real User Monitoring.", scope: "Personal Credit-based pricing plan", value: "7", unit: "days" }),
};

describe("which page should change", () => {
  it("gives each page's own line with only its number swapped, so the column and the scope stay", () => {
    const [a, b] = fixOptions(backups);
    expect(a).toMatchObject({ page: "A", scope: "Free", url: "https://d.test/backup", wording: "Free · On-schedule backup retention: 7 days" });
    expect(b).toMatchObject({ page: "B", scope: "Free plan", wording: "3 databases, 20 active branches, 3-day backup retention" });
  });

  it("never carries words from another column, and never says which page is right", () => {
    for (const o of fixOptions(backups)) expect(o.wording).not.toMatch(/most recently published|On-publish|wrong|incorrect|outdated/i);
  });

  it("swaps the unit with the number when the two pages use different units", () => {
    const [a, b] = fixOptions(rum);
    expect(a.wording).toBe("Available for past 7 days");
    expect(b.wording).toBe("if you have a Personal Credit-based pricing plan, then you get 24 hours of Real User Monitoring.");
  });

  it("leaves out a side whose number cannot be found in its line", () => {
    expect(fixOptions({ a: side({ quote: "no digits here", value: "3", unit: "days" }), b: side({ quote: "7 days", value: "7", unit: "days" }) }).map((o) => o.page)).toEqual(["B"]);
    expect(fixOptions({ a: side({ quote: "3 days", value: null }), b: side({ quote: "7 days", value: "7", unit: "days" }) }).map((o) => o.page)).toEqual([]);
  });
});

describe("where the question is shown", () => {
  const view = { id: 5, pairId: 5, verdict: "red", strength: "3of3", agreeing: 3, voted: 3, level: "strict", handChecked: true, handCheckedAt: null, checkedNotClash: false, checkNote: null, greyNote: null, escalated: false, fixText: "3 databases, 20 active branches, 3-day backup retention (most recently published deploy only)", fixSide: "b", subject: "Netlify Database", attribute: "backup retention", ...backups, votes: [] } as unknown as ClashView;

  it("the JSON and the Markdown copy list both options and no longer carry the stored sentence", () => {
    const j = clashJson(view, "https://x.test", "d.test", []);
    expect(j.whichPageShouldChange.answer).toBe("not stated by the docs");
    expect(j.whichPageShouldChange.options.map((o) => o.lineIfThisPageChanges)).toEqual(["Free · On-schedule backup retention: 7 days", "3 databases, 20 active branches, 3-day backup retention"]);
    expect(JSON.stringify(j)).not.toContain("3-day backup retention (most recently");
    const md = clashMarkdown(view, "https://x.test", "d.test", { state: "red, checked by hand" });
    expect(md).toContain("## Which page should change?");
    expect(md).toContain("- Page A (Free): Free · On-schedule backup retention: 7 days");
    expect(md).not.toContain("3-day backup retention (most recently");
  });

  it("the card page and the check page ask the question and do not show a stored sentence", () => {
    for (const f of ["src/pages/app/site/[domain]/clash/[id].astro", "src/pages/app/check.astro"]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).toContain("Which page should change?");
      expect(src, f).toContain("fixOptions");
      expect(src, f).not.toContain("c.fixText");
    }
  });
});

describe("small labels", () => {
  it("a line from a table says which columns it came from and which plan the value is for", () => {
    const one = sideLine(rum.a);
    expect(one.columns).toBe("Feature | Free | Personal | Pro");
    expect(sideLine(rum.b).columns).toBeNull();
    for (const f of ["src/pages/app/site/[domain]/clash/[id].astro", "src/pages/app/check.astro"]) expect(readFileSync(f, "utf8"), f).toContain("Table columns:");
  });

  it("the card page does not repeat the fact title under the headline", () => {
    const src = readFileSync("src/pages/app/site/[domain]/clash/[id].astro", "utf8");
    expect(src.match(/<h[13]>\{title\}<\/h[13]>/g) ?? []).toHaveLength(1);
  });
});
