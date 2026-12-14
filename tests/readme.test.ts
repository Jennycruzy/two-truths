import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const top = readFileSync("README.md", "utf8");
// the long write-ups live in docs/; the README keeps a summary and a link, and a claim may be made in either
const readme = top + readFileSync("docs/hand-checks.md", "utf8") + readFileSync("docs/copying-editions.md", "utf8");

describe("README claims", () => {
  it("names only files that exist in the Guarantees table", () => {
    const table = readme.slice(readme.indexOf("## Guarantees"), readme.indexOf("## Privacy"));
    const paths = [...table.matchAll(/`((?:src|tests|netlify|scripts)\/[\w./-]+)`/g)].map((m) => m[1]);
    expect(paths.length).toBeGreaterThan(15);
    for (const p of paths) expect(existsSync(p), p).toBe(true);
  });
  it("does not keep the claims that were not true", () => {
    expect(readme).not.toContain("is tested, but it is off");
    expect(readme).not.toContain("refreshed once a day");
    expect(readme).not.toContain("checks every table's ids");
    expect(readme).not.toContain("kept for about an hour");
  });
  it("states the schedule, the retention and the escalation as the code has them", () => {
    expect(readFileSync("netlify/functions/landing-refresh.mts", "utf8")).toContain('schedule: "0 */6 * * *"');
    expect(readme).toContain("runs every 6 hours");
    expect(readme).toContain("deleted within two hours");
    expect(readme).toContain("off by default and on per run");
  });
  it("states how many test files there are, as they are today", () => {
    const files = readdirSync("tests").filter((f) => f.endsWith(".test.ts")).length;
    expect(top).toContain(`${files} test files`);
  });
  it("links the two documents and the license", () => {
    for (const f of ["docs/hand-checks.md", "docs/copying-editions.md", "LICENSE"]) {
      expect(existsSync(f), f).toBe(true);
      expect(top, f).toContain(`](${f})`);
    }
    expect(readFileSync("LICENSE", "utf8")).toContain("Copyright (c) 2026 jennycruzy");
  });
  it("points every app link at production, never at a preview", () => {
    expect(top).not.toContain("deploy-preview");
  });
  it("names no reviewer", () => {
    expect(readme.toLowerCase()).not.toContain("reviewer");
  });
  it("says what the code does about pairing, checks, copies and the status cache", () => {
    expect(readme).toContain("about once a minute");
    expect(readme).not.toContain("at most once a minute");
    expect(readme).not.toContain("takes seconds");
    expect(readme).toContain("Measured on the shared two-CPU box");
    expect(readme).toContain("No model wording is part of the key");
    expect(readme).toContain("the order in which a model listed its facts");
    expect(readme).toContain("hand_check_side3");
    expect(readme).toContain("request of a copy renews its lock");
    expect(readme).toContain("no scheduled job does it");
    expect(readme).toContain("two facts that nothing in the text tells apart");
    expect(readme).toContain("leaves an open copy");
    expect(readme).toContain("the model-call cost and credits");
    expect(readme).toContain("the landing card is kept");
    expect(readme).toContain("never inside a number");
    expect(readme).toContain("finished by the next run if a run stops part way");
    expect(readme).toContain("same ruling repeated under one key");
    expect(readme).not.toContain("never deleted");
    expect(readme).not.toContain("  the source");
    expect(readme).toContain("only if the batch is the one this run created");
    expect(readme).toContain("is not brought again");
    expect(readme).toContain("reports the copy as published");
    expect(readme).toContain("even when one bucket alone is bigger than a run's budget");
    expect(readme).not.toContain("gives its first part each run");
    expect(readme).not.toContain("where the number sits in the quote");
    expect(readme).toContain("a visitor sees exactly what was there before");
    
    expect(readme).toContain("meeting each wait at the next 6-hour tick");
  });

  it("documents the card, desk, feed, JSON and llms.txt routes, and each one exists", () => {
    for (const [phrase, file] of [
      ["/app/site/{domain}/clash/{id}.md", "src/pages/app/site/[domain]/clash/[id].md.ts"],
      ["/app/site/docs.netlify.com/feed.xml", "src/pages/app/site/[domain]/feed.xml.ts"],
      ["/api/clashes?site=docs.netlify.com", "src/pages/api/clashes/index.ts"],
      ["/llms.txt", "src/pages/llms.txt.ts"],
      ["/app/site/{domain}/clash/{id}`", "src/pages/app/site/[domain]/clash/[id].astro"],
      ["/app/site/docs.netlify.com)", "src/pages/app/site/[domain]/index.astro"],
    ] as const) {
      expect(readme, phrase).toContain(phrase);
      expect(existsSync(file), file).toBe(true);
    }
    expect(readme).toContain("Not a clash?");
    expect(readme).toContain("src/data/upstream-fixes.json");
  });

  it("documents the live check limits as the code has them", async () => {
    const code = readFileSync("src/lib/livecheck.ts", "utf8");
    expect(code).toContain("DAILY_CREDIT_CAP = 45");
    expect(code).toContain("MAX_PAGES = 24");
    expect(code).toContain("VISITOR_GAP_SECONDS = 600");
    expect(code).toContain("FRESH_HOURS = 24");
    expect(code).toContain("MAX_RUNNING = 2");
    const { CHECK_USD_CAP } = await import("../src/lib/livecheck.ts");
    expect(Math.round(CHECK_USD_CAP * 180 * 10) / 10).toBe(15);
    const live = readme.slice(readme.indexOf("## Live check"), readme.indexOf("## Cards, site desks and feeds"));
    for (const phrase of ["45 credits", "60 credits", "every 10 minutes", "24 hours", "15 credits", "at most 24"]) expect(live, phrase).toContain(phrase);
    for (const f of ["src/pages/api/live/start.ts", "netlify/functions/live-check-background.mts"]) expect(existsSync(f), f).toBe(true);
  });
});
