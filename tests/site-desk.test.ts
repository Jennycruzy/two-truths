import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { testDb } from "./helpers/db.ts";
import * as store from "../src/lib/store.ts";
import { buildFeed, xmlEscape } from "../src/lib/feed.ts";
import { isSolidRed } from "../src/lib/clash-view.ts";

/** A small well-formedness check: one root, tags nest and close, attributes are quoted, no stray ampersands or angle brackets in text. */
function wellFormed(xml: string): string | null {
  const body = xml.replace(/^<\?xml[^>]*\?>\s*/, "");
  const stack: string[] = [];
  const re = /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[\w:.-]+="[^"<&]*")*)\s*(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  let roots = 0;
  let last = 0;
  while ((m = re.exec(body))) {
    if (m.index !== last) return `unparsed text at ${last}`;
    last = re.lastIndex;
    if (m[5] !== undefined) {
      if (/&(?!(amp|lt|gt|quot|apos);)/.test(m[5])) return "bare ampersand";
      if (stack.length === 0 && m[5].trim()) return "text outside the root";
      continue;
    }
    if (m[1]) {
      if (stack.pop() !== m[2]) return `mismatched ${m[2]}`;
    } else if (!m[4]) {
      if (stack.length === 0) roots++;
      stack.push(m[2]);
    }
  }
  if (last !== body.length) return "trailing text";
  return stack.length === 0 && roots === 1 ? null : "unclosed";
}

describe("the RSS feed", () => {
  const item = { id: 3, title: "Backups: retention — 3 days & 7 days <b>", description: "Quote \"a\" & 'b'", link: "https://x.test/app/site/d.test/clash/3?a=1&b=2", date: "2026-12-11T10:00:00.000Z" };
  const xml = buildFeed({ origin: "https://x.test", domain: "d.test", self: "https://x.test/app/site/d.test/feed.xml", items: [item, { ...item, id: 4 }], updated: "2026-12-12T00:00:00.000Z" });
  it("is well formed RSS 2.0 with one item per card", () => {
    expect(wellFormed(xml)).toBeNull();
    expect(xml).toContain('<rss version="2.0"');
    expect(xml.match(/<item>/g)).toHaveLength(2);
    expect(xml).toContain("<pubDate>Fri, 11 Dec 2026 10:00:00 GMT</pubDate>");
    expect(xml).toContain('<atom:link href="https://x.test/app/site/d.test/feed.xml" rel="self" type="application/rss+xml" />');
    expect(xml).toContain("&lt;b&gt;");
    expect(xml).toContain("a=1&amp;b=2");
  });
  it("an empty feed is still valid", () => {
    expect(wellFormed(buildFeed({ origin: "https://x.test", domain: "d.test", self: "https://x.test/f", items: [], updated: "2026-12-12T00:00:00.000Z" }))).toBeNull();
  });
  it("drops characters XML cannot hold", () => {
    expect(xmlEscape("a\u0000b\u0008c\u001fd")).toBe("abcd");
    expect(wellFormed("<a>&</a>")).toBe("bare ampersand");
  });
  it("the route reads only published, visible cards", () => {
    const src = readFileSync("src/pages/app/site/[domain]/feed.xml.ts", "utf8");
    expect(src).toContain("findSite");
    expect(src).toContain("isSolidRed");
    expect(src).toContain("application/rss+xml");
  });
});

describe("what the site desk reads", () => {
  it("lists scans newest first and every page that was not read, with the reason, and leaves out an unpublished copy", async () => {
    const d = await testDb();
    const [site] = await d.sql<{ id: number }>`INSERT INTO sites (domain, source, base_url, published_at) VALUES ('t.test', 'llms', 'https://t.test', NOW()) RETURNING id`;
    await d.sql`INSERT INTO pages (site_id, url, status, reason, reason_code) VALUES (${site.id}, 'https://t.test/a', 'not_read', 'blocked by robots.txt', 'robots'), (${site.id}, 'https://t.test/b', 'read', NULL, NULL), (${site.id}, 'https://t.test/c', 'not_read', 'timed out', 'timeout')`;
    await d.sql`INSERT INTO scans (site_id, kind, pages_read, pages_skipped, facts, reds, greys) VALUES (${site.id}, 'nightly', 5, 1, 20, 2, 1), (${site.id}, 'live', 6, 0, 22, 3, 1)`;
    const [b] = await d.sql<{ id: number }>`INSERT INTO import_batches (source) VALUES ('x') RETURNING id`;
    await d.sql`INSERT INTO scans (site_id, kind, pages_read, import_batch) VALUES (${site.id}, 'census', 99, ${b.id})`;
    await d.sql`INSERT INTO pages (site_id, url, status, reason, reason_code, import_batch) VALUES (${site.id}, 'https://t.test/z', 'not_read', 'x', 'robots', ${b.id})`;
    const desk = await store.siteDesk(d, site.id);
    expect(desk.scans.map((s) => [s.kind, s.pagesRead])).toEqual([["live", 6], ["nightly", 5]]);
    expect(desk.notRead.map((p) => [p.url, p.reasonCode, p.reason])).toEqual([["https://t.test/a", "robots", "blocked by robots.txt"], ["https://t.test/c", "timeout", "timed out"]]);
    await d.close();
  }, 60000);
  it("a solid red is hand-checked or 3 of 3, and never a card ruled out", () => {
    const c = { verdict: "red" as const, handChecked: false, checkedNotClash: false, strength: "2of3" };
    expect(isSolidRed(c)).toBe(false);
    expect(isSolidRed({ ...c, strength: "3of3" })).toBe(true);
    expect(isSolidRed({ ...c, handChecked: true })).toBe(true);
    expect(isSolidRed({ ...c, handChecked: true, checkedNotClash: true })).toBe(false);
    expect(isSolidRed({ ...c, verdict: "grey" as never, handChecked: true })).toBe(false);
  });
});
