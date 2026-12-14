import { describe, expect, it, vi } from "vitest";
import { callModel, parseGemini } from "../src/lib/gateway.ts";
import { addSpend, budgetToday, startCheck, totalCapCredits, DAILY_CREDIT_CAP, DEFAULT_TOTAL_CAP_CREDITS } from "../src/lib/livecheck.ts";
import { STRONG_MEMBERS } from "../src/core/jury.ts";
import { readFileSync } from "node:fs";
import { testDb } from "./helpers/db.ts";

describe("model calls are paused unless the environment turns them on", () => {
  it("makes no request at all without AI_CALLS_ENABLED=1", async () => {
    const spy = vi.spyOn(globalThis, "fetch");
    const prev = process.env.AI_CALLS_ENABLED;
    delete process.env.AI_CALLS_ENABLED;
    try {
      const r = await callModel("anthropic", "claude-haiku-5-5", "hi", 10, { ANTHROPIC_BASE_URL: "https://x.test", ANTHROPIC_API_KEY: "k" });
      expect(r.ok).toBe(false);
      expect(r.error).toBe("model calls are paused");
      expect(spy).not.toHaveBeenCalled();
    } finally {
      if (prev !== undefined) process.env.AI_CALLS_ENABLED = prev;
      spy.mockRestore();
    }
  });
  it("the stronger jury is never asked: the engine route passes no strong members", () => {
    expect(STRONG_MEMBERS.map((m) => m.model)).toContain("claude-sonnet-5-5");
    expect(readFileSync("netlify/functions/engine-run-background.mts", "utf8")).toContain("strong: undefined");
  });
  it("counts a gemini model's thinking as output, as it is billed", () => {
    expect(parseGemini({ candidates: [{ content: { parts: [{ text: "x" }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 7 } }).tokensOut).toBe(12);
  });
});

describe("live check limits in credits", () => {
  const o = (host: string, now: number) => ({ input: host, bucket: "b-" + host, now: () => now, fetchImpl: (async () => new Response("ok")) as never, resolve: async () => ["93.184.216.34"] });
  it("has the caps the team set", () => {
    expect(DAILY_CREDIT_CAP).toBe(45);
    expect(DEFAULT_TOTAL_CAP_CREDITS).toBe(60);
    expect(totalCapCredits({})).toBe(60);
    expect(totalCapCredits({ LIVE_TOTAL_CAP_CREDITS: "50" })).toBe(50);
  });
  it("pauses new checks for good at the total cap, and a saved edition still opens", async () => {
    const d = await testDb();
    await d.sql`INSERT INTO sites (domain, source, base_url, published_at, last_scan_at) VALUES ('saved.example.com', 'llms', 'https://saved.example.com', NOW(), NOW())`;
    await d.sql`INSERT INTO scans (site_id, kind, pages_read) SELECT id, 'census', 5 FROM sites WHERE domain = 'saved.example.com'`;
    // spread over days so the daily cap is not what stops it
    for (let i = 0; i < 4; i++) await addSpend(d, 15, () => Date.parse(`2026-12-0${i + 1}T10:00:00Z`));
    const now = Date.parse("2026-12-10T10:00:00Z");
    const b = await budgetToday(d, () => now);
    expect(b.totalUsedCredits).toBe(60);
    expect(b.paused).toBe(true);
    expect(await startCheck(d, o("new.example.com", now))).toMatchObject({ kind: "refused", reason: "budget" });
    expect(await startCheck(d, o("saved.example.com", now))).toMatchObject({ kind: "saved" });
    await d.close();
  });
});
