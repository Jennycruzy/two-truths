import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { testDb } from "./helpers/db.ts";
import { listTracked, reviewDecision, seedUpstream, syncFixes } from "../src/lib/fixtracker.ts";
import { fixRows } from "../src/lib/fix-view.ts";
import { readmeTable, UPSTREAM } from "../src/lib/upstream.ts";
import { parseGithubUrl } from "../src/lib/github-url.ts";

type Call = { url: string; headers: Record<string, string> };
const answer = (status: number, body: unknown = {}, etag: string | null = null) => ({ status, headers: { get: (n: string) => (n.toLowerCase() === "etag" ? etag : null) }, json: async () => body });

function fake(routes: (url: string, headers: Record<string, string>) => ReturnType<typeof answer>) {
  const calls: Call[] = [];
  return { calls, fetchImpl: async (url: string, init?: { headers?: Record<string, string> }) => { calls.push({ url, headers: init?.headers ?? {} }); return routes(url, init?.headers ?? {}); } };
}
const PR = "https://api.github.com/repos/cloudflare/cloudflare-docs/pulls/36318";

describe("the list of upstream fixes", () => {
  it("the README table is exactly the list", () => {
    const readme = readFileSync("README.md", "utf8");
    expect(readme).toContain(`<!-- fixes:start -->\n${readmeTable()}\n<!-- fixes:end -->`);
  });
  it("every pull request in the list is a github.com link with a matching repo and number, and keys are unique", () => {
    expect(new Set(UPSTREAM.map((f) => f.key)).size).toBe(UPSTREAM.length);
    for (const f of UPSTREAM.filter((x) => x.kind === "pr")) {
      const ref = parseGithubUrl(f.url ?? "");
      expect(ref, f.key).not.toBeNull();
      expect(`${ref!.owner}/${ref!.repo}`).toBe(f.repo);
      expect(ref!.number).toBe(f.number);
    }
    for (const f of UPSTREAM.filter((x) => x.kind !== "pr")) expect(f.url === null || f.url.startsWith("https://")).toBe(true);
  });
  it("holds the pull requests and the reports the README names", () => {
    expect(UPSTREAM.filter((f) => f.kind === "pr")).toHaveLength(10);
    expect(UPSTREAM.filter((f) => f.kind !== "pr")).toHaveLength(2);
  });
});

describe("review decision", () => {
  it("takes each reviewer's latest answer, and changes requested beats approved", () => {
    expect(reviewDecision([{ user: { login: "a" }, state: "CHANGES_REQUESTED" }, { user: { login: "a" }, state: "APPROVED" }], 0)).toBe("approved");
    expect(reviewDecision([{ user: { login: "a" }, state: "APPROVED" }, { user: { login: "b" }, state: "CHANGES_REQUESTED" }], 0)).toBe("changes_requested");
    expect(reviewDecision([{ user: { login: "a" }, state: "COMMENTED" }], 1)).toBe("review_required");
    expect(reviewDecision([], 0)).toBeNull();
  });
});

describe("the tracker run", () => {
  it("stores state, review and merged date, sends no credential, and keeps the list in the table once", async () => {
    const d = await testDb();
    const f = fake((url) => {
      if (url === PR) return answer(200, { state: "closed", merged: true, merged_at: "2026-12-11T12:00:00Z", title: "Fix subrequests", requested_reviewers: [] }, '"e1"');
      if (url === `${PR}/reviews?per_page=100`) return answer(200, [{ user: { login: "r" }, state: "APPROVED" }], '"r1"');
      if (url.endsWith("per_page=100")) return answer(200, [], '"q"');
      if (url.includes("/pulls/")) return answer(200, { state: "open", merged: false, merged_at: null, requested_reviewers: [{}] }, '"x"');
      return answer(404);
    });
    const r = await syncFixes(d, { fetchImpl: f.fetchImpl, userAgent: "two-truths-test", now: () => Date.parse("2026-12-12T00:00:00Z") });
    expect(r).toMatchObject({ checked: 10, failed: 0, limited: false });
    const rows = await listTracked(d);
    expect(rows).toHaveLength(12);
    const merged = rows.find((x) => x.key === "cloudflare/cloudflare-docs#36318")!;
    expect(merged).toMatchObject({ state: "merged", review: "approved", mergedAt: "2026-12-11T12:00:00.000Z", checkedAt: "2026-12-12T00:00:00.000Z" });
    expect(rows.find((x) => x.key === "cloudflare/cloudflare-docs#36344")).toMatchObject({ state: "open", review: "review_required" });
    for (const c of f.calls) {
      expect(c.url.startsWith("https://api.github.com/repos/")).toBe(true);
      expect(Object.keys(c.headers).map((k) => k.toLowerCase())).not.toContain("authorization");
      expect(c.headers["user-agent"]).toBe("two-truths-test");
    }
    await seedUpstream(d);
    expect((await listTracked(d)).find((x) => x.key === merged.key)!.state).toBe("merged");
    expect(await listTracked(d)).toHaveLength(12);
    expect(await listTracked(d, "developers.cloudflare.com")).toHaveLength(5);
    await d.close();
  }, 60000);

  it("asks again with the stored ETag and treats 304 as unchanged", async () => {
    const d = await testDb();
    const first = fake((url) => (url === PR ? answer(200, { state: "open", merged: false, requested_reviewers: [] }, '"e1"') : url.endsWith("per_page=100") ? answer(200, [], '"r1"') : answer(404)));
    await syncFixes(d, { fetchImpl: first.fetchImpl, userAgent: "t" });
    const second = fake((url, h) => (h["if-none-match"] ? answer(304) : url === PR ? answer(500) : answer(304)));
    const r = await syncFixes(d, { fetchImpl: second.fetchImpl, userAgent: "t" });
    expect(r.failed).toBe(0);
    const mine = second.calls.find((c) => c.url === PR)!;
    expect(mine.headers["if-none-match"]).toBe('"e1"');
    expect(second.calls.find((c) => c.url === `${PR}/reviews?per_page=100`)!.headers["if-none-match"]).toBe('"r1"');
    expect(r.unchanged).toBeGreaterThan(0);
    await d.close();
  }, 60000);

  it("one failing link does not stop the others, and a spent limit stops the run", async () => {
    const d = await testDb();
    const a = fake((url) => (url === PR ? answer(500) : url.endsWith("per_page=100") ? answer(200, []) : answer(200, { state: "open", merged: false, requested_reviewers: [] }, '"z"')));
    const r = await syncFixes(d, { fetchImpl: a.fetchImpl, userAgent: "t" });
    expect(r.failed).toBe(1);
    expect(r.checked).toBe(10);
    const [bad] = await d.sql<{ poll_error: string }>`SELECT poll_error FROM fixes WHERE upstream_key = 'cloudflare/cloudflare-docs#36318'`;
    expect(bad.poll_error).toContain("500");
    const b = fake(() => answer(403));
    const lim = await syncFixes(d, { fetchImpl: b.fetchImpl, userAgent: "t" });
    expect(lim.limited).toBe(true);
    expect(b.calls).toHaveLength(1);
    await d.close();
  }, 60000);

  it("an approved link from a reader is polled too, a pending one is not", async () => {
    const d = await testDb();
    const [site] = await d.sql<{ id: number }>`INSERT INTO sites (domain, source, base_url, published_at) VALUES ('t.test', 'llms', 'https://t.test', NOW()) RETURNING id`;
    const [page] = await d.sql<{ id: number }>`INSERT INTO pages (site_id, url, status, sha256) VALUES (${site.id}, 'https://t.test/a', 'read', 's') RETURNING id`;
    const fa = (await d.sql<{ id: number }>`INSERT INTO facts (page_id, page_sha, subject, attribute, quote, quote_offset, model, value_text, qualifier, dimension) VALUES (${page.id}, 's', 'S', 'a', 'q', 0, 'm', '1', 'exact', 'time') RETURNING id`)[0].id;
    const fb = (await d.sql<{ id: number }>`INSERT INTO facts (page_id, page_sha, subject, attribute, quote, quote_offset, model, value_text, qualifier, dimension) VALUES (${page.id}, 's', 'S', 'a', 'q2', 0, 'm', '2', 'exact', 'time') RETURNING id`)[0].id;
    const [pr] = await d.sql<{ id: number }>`INSERT INTO pairs (fact_a, fact_b, values_differ, kind, match_level, site_id) VALUES (${fa}, ${fb}, TRUE, 'differs', 'strict', ${site.id}) RETURNING id`;
    const [c] = await d.sql<{ id: number }>`INSERT INTO clashes (pair_id, verdict, fix_tokens_in, fix_tokens_out) VALUES (${pr.id}, 'red', 1, 1) RETURNING id`;
    await d.sql`INSERT INTO fixes (clash_id, url, kind, state, approved_at) VALUES (${c.id}, 'https://github.com/o/r/issues/5', 'issue', 'open', NOW())`;
    await d.sql`INSERT INTO fixes (clash_id, url, kind, state) VALUES (${c.id}, 'https://github.com/o/r/issues/6', 'issue', 'pending')`;
    const f = fake((url) => (url === "https://api.github.com/repos/o/r/issues/5" ? answer(200, { state: "closed" }, '"i"') : answer(404)));
    await syncFixes(d, { fetchImpl: f.fetchImpl, userAgent: "t" });
    expect(f.calls.some((x) => x.url.endsWith("/issues/6"))).toBe(false);
    const [row] = await d.sql<{ state: string }>`SELECT state FROM fixes WHERE url = 'https://github.com/o/r/issues/5'`;
    expect(row.state).toBe("closed");
    await d.close();
  }, 60000);

  it("the site shows the list's wording until the tracker has read GitHub, then the stored state", async () => {
    const d = await testDb();
    const before = fixRows(await listTracked(d));
    expect(before).toHaveLength(12);
    expect(before.every((r) => !r.live)).toBe(true);
    expect(before[0].line).toBe(UPSTREAM[0].state);
    await syncFixes(d, { fetchImpl: fake((u) => (u === PR ? answer(200, { state: "open", merged: false, requested_reviewers: [] }, '"e"') : answer(404))).fetchImpl, userAgent: "t" });
    const after = fixRows(await listTracked(d), "developers.cloudflare.com");
    expect(after.find((r) => r.label === "cloudflare-docs #36318")).toMatchObject({ live: true, line: "Open" });
    expect(after).toHaveLength(5);
    await d.close();
  }, 60000);
});

describe("the scheduled function", () => {
  it("runs every 6 hours and reads no token", () => {
    const src = readFileSync("netlify/functions/fix-tracker.mts", "utf8");
    expect(src).toContain('schedule: "0 */6 * * *"');
    expect(src).not.toMatch(/token|authorization|process\.env\.(GITHUB|GH)/i);
    expect(readFileSync("src/lib/fixtracker.ts", "utf8")).not.toMatch(/authorization:|bearer/i);
  });
});
