import { describe, expect, it } from "vitest";
import { findNotice } from "../src/lib/fixtracker.ts";
import { fixLine, fixRows } from "../src/lib/fix-view.ts";

const clerk = "https://github.com/clerk/clerk-docs/pull/3554";
describe("a closed pull request taken in elsewhere is not shown as closed", () => {
  it("finds the migration notice among the comments", () => {
    const notice = { html_url: `${clerk}#issuecomment-1`, body: "<!-- clerk-docs-migration-notice -->\n@x thanks! This PR has been migrated into Clerk's internal monorepo with your commits and authorship preserved. Closing it here is the merge path for external contributions, not a rejection." };
    expect(findNotice([{ html_url: "a", body: "looks good" }, notice])).toBe(`${clerk}#issuecomment-1`);
    expect(findNotice([{ html_url: "a", body: "Closing, not needed anymore" }])).toBeNull();
    expect(findNotice([])).toBeNull();
  });
  it("shows closed only when no notice exists", () => {
    expect(fixLine({ kind: "pr", state: "closed", review: null, mergedAt: null, noticeUrl: `${clerk}#issuecomment-1`, url: clerk })).toBe("Accepted into Clerk's internal repo, waiting for review");
    expect(fixLine({ kind: "pr", state: "closed", review: null, mergedAt: null, noticeUrl: null, url: clerk })).toBe("Closed without merging");
    expect(fixLine({ kind: "pr", state: "merged", review: null, mergedAt: "2026-12-14T15:11:35Z" })).toBe("Merged 14 Dec 2026");
  });
  it("the list itself says the same before the tracker has read GitHub", () => {
    const rows = fixRows([]);
    expect(rows.find((r) => r.label.includes("clerk-docs"))!.line).toBe("Accepted into Clerk's internal repo, waiting for review");
    expect(rows.find((r) => r.label.includes("clerk-docs"))!.noticeUrl).toContain("issuecomment");
    expect(rows.find((r) => r.where.includes("PostHog") || r.label.includes("posthog"))!.line).toBe("Merged 14 Dec");
  });
});
