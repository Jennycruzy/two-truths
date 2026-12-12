import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { testDb } from "./helpers/db.ts";
import * as store from "../src/lib/store.ts";
import { addFlag, approvedFixes, clearFlags, decideFix, flagCounts, pendingFixes, submitFix } from "../src/lib/engagement.ts";
import { parseGithubUrl } from "../src/lib/github-url.ts";
import { callerBucket } from "../src/lib/ratelimit.ts";
import { fixLine } from "../src/lib/fix-view.ts";
import { cardId, findSite } from "../src/lib/site-lookup.ts";

async function card() {
  const d = await testDb();
  const [site] = await d.sql<{ id: number }>`INSERT INTO sites (domain, source, base_url, published_at) VALUES ('t.test', 'llms', 'https://t.test', NOW()) RETURNING id`;
  const [page] = await d.sql<{ id: number }>`INSERT INTO pages (site_id, url, status, sha256, title) VALUES (${site.id}, 'https://t.test/a', 'read', 's', 'T') RETURNING id`;
  const fact = async (q: string, v: string) => (await d.sql<{ id: number }>`INSERT INTO facts (page_id, page_sha, subject, attribute, quote, quote_offset, model, value_text, qualifier, dimension, unit_norm) VALUES (${page.id}, 's', 'S', 'retention', ${q}, 0, 'm', ${v}, 'exact', 'time', 's') RETURNING id`)[0].id;
  const [f1, f2] = [await fact("kept 3 days", "3"), await fact("kept 7 days", "7")];
  const [pr] = await d.sql<{ id: number }>`INSERT INTO pairs (fact_a, fact_b, values_differ, kind, match_level, site_id) VALUES (${f1}, ${f2}, TRUE, 'differs', 'strict', ${site.id}) RETURNING id`;
  const [c] = await d.sql<{ id: number }>`INSERT INTO clashes (pair_id, verdict, strength, agreeing, voted, fix_tokens_in, fix_tokens_out) VALUES (${pr.id}, 'red', '3of3', 3, 3, 1, 1) RETURNING id`;
  return { d, site: site.id, clash: c.id };
}

describe("a link to a fix", () => {
  it("accepts a pull request or an issue on github.com and nothing else", () => {
    expect(parseGithubUrl("https://github.com/cloudflare/cloudflare-docs/pull/36318")).toMatchObject({ kind: "pr", number: 36318, url: "https://github.com/cloudflare/cloudflare-docs/pull/36318" });
    expect(parseGithubUrl("  https://github.com/a/b/issues/7/?x=1#c ")).toMatchObject({ kind: "issue", number: 7, url: "https://github.com/a/b/issues/7" });
    expect(parseGithubUrl("https://github.com/a/b/pull/7/files")?.url).toBe("https://github.com/a/b/pull/7");
    for (const bad of [
      "http://github.com/a/b/pull/1", "https://github.com.evil.test/a/b/pull/1", "https://evil.test/github.com/a/b/pull/1", "https://gist.github.com/a/b/pull/1",
      "https://github.com@evil.test/a/b/pull/1", "https://user:pw@github.com/a/b/pull/1", "https://github.com:8080/a/b/pull/1", "https://github.com/a/b", "https://github.com/a/b/tree/main",
      "https://github.com/a/b/pull/0", "https://github.com/a/b/pull/x", "https://github.com/a/b/issues/1/files", "https://github.com/../b/pull/1", "javascript:alert(1)", "", "not a url",
    ]) expect(parseGithubUrl(bad), bad).toBeNull();
  });
});

describe("Not a clash? reports", () => {
  it("count once per caller, hide a card at two from different callers and show it again after a re-check", async () => {
    const { d, site, clash } = await card();
    const shown = async () => (await store.listClashes(d, site)).length;
    expect(await shown()).toBe(1);
    const a = callerBucket("flag", "1.1.1.1", () => 0, "salt");
    const b = callerBucket("flag", "2.2.2.2", () => 0, "salt");
    expect(a).not.toBe(b);
    expect(a).not.toContain("1.1.1.1");
    expect(await addFlag(d, clash, a, "same plan")).toMatchObject({ added: true, open: 1, hidden: false });
    expect(await addFlag(d, clash, a, null)).toMatchObject({ added: false, open: 1, hidden: false });
    expect(await shown()).toBe(1);
    expect(await addFlag(d, clash, b, null)).toMatchObject({ added: true, open: 2, hidden: true });
    expect(await shown()).toBe(0);
    expect((await store.listClashes(d, site, { offset: 0, limit: 5, id: clash, includeHidden: true })).length).toBe(1);
    expect(await flagCounts(d)).toEqual([{ clash, open: 2, total: 2, hidden: true, notes: ["same plan"] }]);
    await store.handCheck(d, clash, { action: "confirm" });
    expect(await shown()).toBe(1);
    expect((await flagCounts(d))[0]).toMatchObject({ open: 0, total: 2, hidden: false });
    expect(await clearFlags(d, clash)).toBe(0);
    expect(await addFlag(d, 999, a, null)).toBeNull();
    await d.close();
  }, 60000);

  it("a card of an unpublished edition cannot be reported", async () => {
    const { d, site, clash } = await card();
    await d.sql`UPDATE sites SET published_at = NULL WHERE id = ${site}`;
    expect(await addFlag(d, clash, "b", null)).toBeNull();
    expect(await submitFix(d, clash, "https://github.com/a/b/pull/1")).toEqual({ ok: false, error: "no such card" });
    await d.close();
  }, 60000);
});

describe("Track a fix", () => {
  it("is stored pending, never shown before approval, and shown after", async () => {
    const { d, clash } = await card();
    expect(await submitFix(d, clash, "https://example.com/a/b/pull/1")).toMatchObject({ ok: false });
    expect(await submitFix(d, clash, "https://github.com/a/b/pull/12/")).toEqual({ ok: true, kind: "pr", url: "https://github.com/a/b/pull/12", already: false });
    expect(await submitFix(d, clash, "https://github.com/a/b/pull/12")).toMatchObject({ ok: true, already: true });
    expect(await approvedFixes(d, clash)).toEqual([]);
    const [p] = await pendingFixes(d);
    expect(p).toMatchObject({ clash, kind: "pr", url: "https://github.com/a/b/pull/12" });
    expect(await decideFix(d, p.id, true)).toBe(true);
    expect(await decideFix(d, p.id, true)).toBe(false);
    expect((await approvedFixes(d, clash)).map((f) => [f.url, f.state])).toEqual([["https://github.com/a/b/pull/12", "open"]]);
    expect(await pendingFixes(d)).toEqual([]);
    await d.close();
  }, 60000);

  it("a rejected link is removed and at most ten wait on one card", async () => {
    const { d, clash } = await card();
    for (let i = 1; i <= 10; i++) expect((await submitFix(d, clash, `https://github.com/a/b/issues/${i}`)).ok).toBe(true);
    expect(await submitFix(d, clash, "https://github.com/a/b/issues/11")).toMatchObject({ ok: false });
    const [first] = await pendingFixes(d);
    expect(await decideFix(d, first.id, false)).toBe(true);
    expect(await pendingFixes(d)).toHaveLength(9);
    await d.close();
  }, 60000);

  it("fix words say what the tracker stored", () => {
    expect(fixLine({ kind: "pr", state: "merged", review: "approved", mergedAt: "2026-12-11T10:00:00Z" })).toBe("Merged 11 Dec 2026");
    expect(fixLine({ kind: "pr", state: "open", review: "approved", mergedAt: null })).toBe("Open, approved");
    expect(fixLine({ kind: "pr", state: "closed", review: null, mergedAt: null })).toBe("Closed without merging");
    expect(fixLine({ kind: "forum", state: "open", review: null, mergedAt: null })).toBe("Reported");
  });
});

describe("the card page and its routes", () => {
  it("card ids are plain numbers", () => {
    expect(cardId("12")).toBe(12);
    for (const bad of ["0", "-1", "1e3", "12.md", "", "01", "99999999999"]) expect(cardId(bad), bad).toBeNull();
  });
  it("a site is found only when published and with a plain host name", async () => {
    const { d, site } = await card();
    expect((await findSite(d, "T.test"))?.id).toBe(site);
    expect(await findSite(d, "t.test/../x")).toBeNull();
    expect(await findSite(d, "nope.test")).toBeNull();
    await d.sql`UPDATE sites SET published_at = NULL`;
    expect(await findSite(d, "t.test")).toBeNull();
    await d.close();
  }, 60000);
  it("the form routes are limited per caller and only send a reader back to a card path", () => {
    const flag = readFileSync("src/pages/api/clashes/flag.ts", "utf8");
    const fix = readFileSync("src/pages/api/clashes/fix.ts", "utf8");
    expect(flag).toContain("allowRequest");
    expect(fix).toContain("allowRequest");
    const forms = readFileSync("src/lib/forms.ts", "utf8");
    expect(forms).toContain("clash\\/[0-9]+$");
  });
  it("the admin route needs the token", () => {
    const src = readFileSync("src/pages/api/engine/reader-reports.ts", "utf8");
    expect(src.match(/tokenOk\(/g)?.length).toBe(2);
  });
});
