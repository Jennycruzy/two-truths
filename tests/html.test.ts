import { describe, expect, it } from "vitest";
import { looksLikeEmptyShell, parseHtml } from "../src/core/html.ts";

const PAGE = `<!doctype html><html><head><title>Limits | Example Docs</title>
<style>.x{color:red}</style><script>var a = "10 MB";</script></head>
<body>
<header><nav><a href="/">Home</a> <a href="/pricing">Pricing 5 plans</a></nav></header>
<main>
<h1>Platform limits</h1>
<p>Each request can take up to <strong>30 seconds</strong>.<br>Longer jobs need a queue.</p>
<h2>Sizes</h2>
<ul><li>Request body: 100&nbsp;MB<ul><li>Streaming: unlimited</li></ul></li><li>Header size: 8 KB</li></ul>
<table>
<thead><tr><th>Plan</th><th>Retention</th></tr></thead>
<tbody><tr><td>Free</td><td>3 days</td></tr><tr><td>Pro</td><td>30 days</td></tr></tbody>
</table>
<pre>timeout = 99</pre>
<div>A bare div of text, 5 requests per second.</div>
</main>
<footer>Copyright 2026 &amp; 1000 rights</footer>
</body></html>`;

describe("parseHtml", () => {
  const page = parseHtml(PAGE);

  it("uses the h1 as the title", () => expect(page.title).toBe("Platform limits"));

  it("drops navigation, scripts, styles and footers", () => {
    const all = page.units.map((u) => u.text).join("\n");
    expect(all).not.toMatch(/Pricing 5 plans|var a|color:red|Copyright/);
  });

  it("drops preformatted code blocks", () => {
    expect(page.units.some((u) => u.text.includes("timeout = 99"))).toBe(false);
  });

  it("keeps a paragraph's inline text and turns br into a space", () => {
    const p = page.units.find((u) => u.text.startsWith("Each request"));
    expect(p?.text).toBe("Each request can take up to 30 seconds. Longer jobs need a queue.");
  });

  it("tracks the heading path", () => {
    const p = page.units.find((u) => u.text.startsWith("Header size"));
    expect(p?.headingPath).toEqual(["Platform limits", "Sizes"]);
  });

  it("emits list items, including nested ones, separately", () => {
    const items = page.units.filter((u) => u.kind === "item").map((u) => u.text);
    expect(items).toEqual(["Request body: 100 MB", "Streaming: unlimited", "Header size: 8 KB"]);
  });

  it("turns table rows into rows with the header attached", () => {
    const rows = page.units.filter((u) => u.kind === "row");
    expect(rows.map((r) => r.text)).toEqual(["Free | 3 days", "Pro | 30 days"]);
    expect(rows[0].tableHeader).toBe("Plan | Retention");
  });

  it("reads text that sits directly in a div", () => {
    expect(page.units.some((u) => u.text === "A bare div of text, 5 requests per second.")).toBe(true);
  });

  it("falls back to the document title when there is no h1", () => {
    expect(parseHtml("<html><head><title>Only a title</title></head><body><p>x</p></body></html>").title).toBe("Only a title");
  });

  it("returns no units for an empty body", () => {
    expect(parseHtml("<html><body></body></html>").units).toEqual([]);
  });

  it("decodes entities in text", () => {
    expect(parseHtml("<main><p>R&amp;D takes 2&nbsp;days</p></main>").units[0].text).toBe("R&D takes 2 days");
  });
});

describe("looksLikeEmptyShell", () => {
  it("flags a script-rendered shell", () => {
    const html = '<html><body><div id="root"></div><script src="/app.js"></script></body></html>';
    expect(looksLikeEmptyShell(html, parseHtml(html).units)).toBe(true);
  });
  it("does not flag a page with real text", () => {
    const text = "word ".repeat(80);
    const html = `<html><body><main><p>${text}</p></main><script src="/a.js"></script></body></html>`;
    expect(looksLikeEmptyShell(html, parseHtml(html).units)).toBe(false);
  });
});
