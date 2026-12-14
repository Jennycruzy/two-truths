import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { testDb } from "./helpers/db.ts";
import { isTranslated, recordResult } from "../src/lib/game.ts";

describe("rounds in another language are never dealt", () => {
  it("a language folder anywhere in the first path segments marks the page", () => {
    expect(isTranslated("https://platform.claude.com/docs/de/manage-claude/usage", "bis zu 1.000 pro Seite, wenn du ?limit= übergibst")).toBe(true);
    expect(isTranslated("https://docs.example.com/docs/fr/limits", "Up to 5 GB")).toBe(true);
    expect(isTranslated("https://docs.example.com/docs/limits", "Up to 5 GB of storage per project for the Free plan")).toBe(false);
  });
  it("every German quote in the recorded sample is caught", () => {
    const cards = JSON.parse(readFileSync("tests/fixtures/census-cards.json", "utf8")) as { a: { url: string; quote: string }; b: { url: string; quote: string } }[];
    let seen = 0;
    for (const c of cards) for (const s of [c.a, c.b]) if (/\/docs\/(de|fr|ja|ko|es|pt|ru|zh)\b/.test(s.url)) { seen++; expect(isTranslated(s.url, s.quote), s.url + s.quote).toBe(true); }
    expect(seen).toBeGreaterThan(3);
  });
});

describe("how a finished game compares", () => {
  it("says nothing until 20 games are stored, then how many earlier players the score beat", async () => {
    const d = await testDb();
    for (let i = 0; i < 20; i++) expect((await recordResult(d, i % 5, 8))!.beat).toBeNull();
    const r = (await recordResult(d, 8, 8))!;
    expect(r.plays).toBe(20);
    expect(r.beat).toBe(100);
    expect((await recordResult(d, 0, 8))!.beat).toBe(0);
    expect(await recordResult(d, 9, 8)).toBeNull();
    await d.close();
  }, 60000);
  it("the page marks the chosen button and meets the numbers on the sign", () => {
    const s = readFileSync("src/scripts/play.ts", "utf8");
    expect(s).toContain("your pick, right");
    expect(s).toContain("your pick, wrong");
    expect(s).toContain("collide(pair, cards, a.truth)");
    expect(s).toContain("backgroundSize");
    expect(s).toContain("reduced");
    expect(s).toContain("You beat");
  });
});
