import { describe, expect, it } from "vitest";
import { parseMarkdown } from "../src/core/markdown.ts";
import { layoutPage } from "../src/core/page.ts";
import { buildSnippets, filterStats, snippetHash } from "../src/core/snippets.ts";

const MD = `---
title: "Billing and usage"
---

# Billing and usage

Netlify Database is billed by compute and storage. Storage is billed per GB-month.

## Limits

| Limit | Free | Personal | Pro |
|-------|------|----------|-----|
| Databases per account | 3 databases | 5 databases | 50 databases |
| On-schedule backup retention | 3 days | 7 days | 30 days |
| Support | Community | Email | Priority |

- Branches are copied from production.
- Each database can have up to 20 branches on the Free plan.

Restoring takes a few minutes.
`;

const page = layoutPage(parseMarkdown(MD));
const snippets = buildSnippets(page);

describe("buildSnippets", () => {
  it("keeps only the sentences, items and rows that hold a fact", () => {
    expect(snippets.map((s) => s.text)).toEqual([
      "Databases per account | 3 databases | 5 databases | 50 databases",
      "On-schedule backup retention | 3 days | 7 days | 30 days",
      "Each database can have up to 20 branches on the Free plan.",
    ]);
  });

  it("numbers the kept snippets in order", () => expect(snippets.map((s) => s.idx)).toEqual([0, 1, 2]));

  it("attaches the table header to a row", () => {
    expect(snippets[1].tableHeader).toBe("Limit | Free | Personal | Pro");
    expect(snippets[1].kind).toBe("row");
  });

  it("attaches the heading path", () => expect(snippets[1].headingPath).toEqual(["Billing and usage", "Limits"]));

  it("records offsets that point at the snippet inside the page text", () => {
    for (const s of snippets) expect(page.text.slice(s.offset, s.offset + s.text.length)).toBe(s.text);
  });

  it("gives equal snippets in equal context the same hash", () => {
    const again = buildSnippets(layoutPage(parseMarkdown(MD)));
    expect(again.map((s) => s.hash)).toEqual(snippets.map((s) => s.hash));
  });

  it("gives the same sentence a different hash under a different heading", () => {
    expect(snippetHash(["A"], undefined, "x 5 MB")).not.toBe(snippetHash(["B"], undefined, "x 5 MB"));
  });

  it("splits a long list item into sentences", () => {
    const long = `- ${"Background words here. ".repeat(40)}It allows 10 MB uploads.`;
    const s = buildSnippets(layoutPage(parseMarkdown(long)));
    expect(s.map((x) => x.text)).toEqual(["It allows 10 MB uploads."]);
  });

  it("returns nothing for a page with no numbers", () => {
    expect(buildSnippets(layoutPage(parseMarkdown("# Hello\n\nJust words here, nothing hard.")))).toEqual([]);
  });
});

describe("filterStats", () => {
  const stats = filterStats(page, snippets);
  it("counts the page text before and the snippet text after", () => {
    expect(stats.charsBefore).toBe(page.text.length);
    expect(stats.charsAfter).toBe(snippets.reduce((n, s) => n + s.text.length, 0));
    expect(stats.snippets).toBe(3);
  });
  it("reports the reduction as before divided by after", () => {
    expect(stats.ratio).toBeCloseTo(stats.charsBefore / stats.charsAfter, 10);
    expect(stats.ratio).toBeGreaterThan(1);
  });
  it("reports 0 when nothing was kept", () => {
    expect(filterStats(page, []).ratio).toBe(0);
  });
});

describe("lead-ins and code lines", () => {
  const md = "# Errors\n\nLimits:\n\n- Security update pull requests: 10\n- Version update pull requests: 5\n\nSteps:\n\n- Connect to port 25\n\n```txt\n250-SIZE 5242880\n```\n";
  const sn = () => buildSnippets(layoutPage(parseMarkdown(md)));

  it("keeps a bare-number list item under a Limits lead-in and records the lead-in", () => {
    const items = sn().filter((s) => s.kind === "item");
    expect(items.map((s) => s.text)).toContain("Security update pull requests: 10");
    expect(items.find((s) => s.text.startsWith("Security"))?.lead).toBe("Limits:");
  });

  it("does not keep a bare number under a lead-in that is not about limits", () => {
    expect(sn().some((s) => s.text.includes("port 25"))).toBe(false);
  });

  it("keeps a code line that states a limit", () => {
    expect(sn().some((s) => s.text === "250-SIZE 5242880")).toBe(true);
  });

  it("hashes a snippet without a lead-in exactly as before", () => {
    expect(snippetHash(["A"], undefined, "t")).toBe(snippetHash(["A"], undefined, "t", undefined));
    expect(snippetHash(["A"], undefined, "t", "Limits:")).not.toBe(snippetHash(["A"], undefined, "t"));
  });
});
