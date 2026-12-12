import { describe, expect, it } from "vitest";
import { cleanInline, parseMarkdown, splitTableRow } from "../src/core/markdown.ts";
import { layoutPage } from "../src/core/page.ts";

const BACKUP_PAGE = `---
title: "Backup and recovery"
description: "How Netlify Database backs up your data."
---

> For the complete documentation index for AI agents, see [llms.txt](https://docs.netlify.com/llms.txt).

## Backup retention

Backups are retained based on your [Credit-based pricing plan](/manage/billing/credit-based-pricing-plans/).

The retention mechanism depends on the [type of backup](#when-backups-are-taken):
* On-schedule backups are kept for a fixed amount of days.
* On-publish backups are kept for up to a fixed amount of previous backups.

| Plan | On-schedule backup retention | On-publish backup retention |
|------|------------------------------|-----------------------------|
| Free | 3 days | Backup of the most recently published deploy only |
| Personal | 7 days | Backups of last 3 deploys |

## Restore a backup

### Caution - Should I restore a backup?

Restoring replaces **all** data.
`;

describe("cleanInline", () => {
  it("keeps link text and drops the target", () => expect(cleanInline("see [the docs](/a/b/) now")).toBe("see the docs now"));
  it("drops images but keeps alt text", () => expect(cleanInline("![graph](x.png) usage")).toBe("graph usage"));
  it("removes bold and italic markers", () => expect(cleanInline("**10 MB** and *fast* and _slow_")).toBe("10 MB and fast and slow"));
  it("removes code ticks", () => expect(cleanInline("set `timeout` to 30")).toBe("set timeout to 30"));
  it("strips inline HTML tags", () => expect(cleanInline("a<br />b <strong>c</strong>")).toBe("a b c"));
  it("decodes entities", () => expect(cleanInline("&check; included")).toBe("✓ included"));
  it("keeps a multiplication star between numbers", () => expect(cleanInline("5 * 3 = 15")).toBe("5 * 3 = 15"));
  it("unescapes escaped pipes", () => expect(cleanInline("a \\| b")).toBe("a | b"));
  it("keeps underscores inside identifiers", () => expect(cleanInline("set max_size_mb to 5")).toBe("set max_size_mb to 5"));
});

describe("splitTableRow", () => {
  it("splits on pipes and trims", () => expect(splitTableRow("| a | b |")).toEqual(["a", "b"]));
  it("keeps empty cells", () => expect(splitTableRow("| a |  | c |")).toEqual(["a", "", "c"]));
  it("does not split on an escaped pipe", () => expect(splitTableRow("| a \\| b | c |")).toEqual(["a | b", "c"]));
  it("works without outer pipes", () => expect(splitTableRow("a | b")).toEqual(["a", "b"]));
});

describe("parseMarkdown", () => {
  const page = parseMarkdown(BACKUP_PAGE);

  it("reads the title from the front matter", () => expect(page.title).toBe("Backup and recovery"));

  it("turns headings into units with their path", () => {
    const h = page.units.filter((u) => u.kind === "heading").map((u) => u.headingPath);
    expect(h[0]).toEqual(["Backup and recovery", "Backup retention"]);
    expect(h[2]).toEqual(["Backup and recovery", "Restore a backup", "Caution - Should I restore a backup?"]);
  });

  it("keeps list items as items", () => {
    const items = page.units.filter((u) => u.kind === "item").map((u) => u.text);
    expect(items).toEqual([
      "On-schedule backups are kept for a fixed amount of days.",
      "On-publish backups are kept for up to a fixed amount of previous backups.",
    ]);
  });

  it("turns table rows into rows that carry the table header", () => {
    const rows = page.units.filter((u) => u.kind === "row");
    expect(rows.map((r) => r.text)).toEqual([
      "Free | 3 days | Backup of the most recently published deploy only",
      "Personal | 7 days | Backups of last 3 deploys",
    ]);
    expect(rows[0].tableHeader).toBe("Plan | On-schedule backup retention | On-publish backup retention");
    expect(rows[0].headingPath).toEqual(["Backup and recovery", "Backup retention"]);
  });

  it("removes link markup from paragraphs", () => {
    const p = page.units.find((u) => u.text.startsWith("Backups are retained"));
    expect(p?.text).toBe("Backups are retained based on your Credit-based pricing plan.");
  });

  it("does not leak the separator row into the data", () => {
    expect(page.units.some((u) => /^-+/.test(u.text) || u.text.includes("|---"))).toBe(false);
  });

  it("skips fenced code", () => {
    const p = parseMarkdown("# T\n\n```toml\ntimeout = 30\n```\n\nAfter.");
    expect(p.units.map((u) => u.text)).toEqual(["T", "After."]);
  });

  it("joins wrapped paragraph lines", () => {
    const p = parseMarkdown("# T\n\nfirst line\nsecond line\n\nnext");
    expect(p.units.filter((u) => u.kind === "text").map((u) => u.text)).toEqual(["first line second line", "next"]);
  });

  it("appends indented continuation lines to a list item", () => {
    const p = parseMarkdown("- first\n  continued\n- second");
    expect(p.units.map((u) => u.text)).toEqual(["first continued", "second"]);
  });

  it("handles a page with no front matter and no headings", () => {
    const p = parseMarkdown("Just text with 5 MB.");
    expect(p.title).toBeNull();
    expect(p.units).toEqual([{ kind: "text", text: "Just text with 5 MB.", headingPath: [] }]);
  });

  it("ignores lines that hold only MDX tags", () => {
    const p = parseMarkdown("<Tabs>\n<TabItem label=\"a\">\n\nBody 3 days.\n\n</TabItem>\n</Tabs>");
    expect(p.units.map((u) => u.text)).toEqual(["Body 3 days."]);
  });

  it("keeps a table whose separator has alignment colons", () => {
    const p = parseMarkdown("| a | b |\n|:--|--:|\n| 1 | 2 |");
    expect(p.units).toHaveLength(1);
    expect(p.units[0].text).toBe("1 | 2");
  });

  it("ends a table at a blank line", () => {
    const p = parseMarkdown("| a | b |\n|---|---|\n| 1 | 2 |\n\nAfter | text");
    expect(p.units.map((u) => u.kind)).toEqual(["row", "text"]);
  });

  it("returns an empty unit list for an empty page", () => expect(parseMarkdown("").units).toEqual([]));
});

describe("layoutPage", () => {
  it("records each unit's offset inside the page text", () => {
    const laid = layoutPage(parseMarkdown(BACKUP_PAGE));
    for (const u of laid.units) expect(laid.text.slice(u.offset, u.offset + u.text.length)).toBe(u.text);
  });
});

describe("limit lines in fenced code", () => {
  it("keeps a transcript line that states a limit and leaves the rest of the block", () => {
    const p = parseMarkdown("# SMTP\n\n```txt\n250-AUTH PLAIN\n250-SIZE 5242880\ntimeout = 30\n```\n\nAfter.");
    expect(p.units.filter((u) => u.code).map((u) => u.text)).toEqual(["250-SIZE 5242880"]);
    expect(p.units.filter((u) => !u.code).map((u) => u.text)).toEqual(["SMTP", "After."]);
  });
  it("leaves the page text the same as before the line was kept", () => {
    const a = layoutPage(parseMarkdown("# T\n\n```txt\n250-SIZE 5242880\n```\n\nAfter."));
    const b = layoutPage(parseMarkdown("# T\n\n```txt\n250-AUTH\n```\n\nAfter."));
    expect(a.text).toBe(b.text);
  });
});
