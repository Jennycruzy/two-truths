import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const readme = readFileSync("README.md", "utf8");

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
    expect(readFileSync("netlify/functions/landing-refresh.mts", "utf8")).toContain('schedule: "@hourly"');
    expect(readme).toContain("runs every hour");
    expect(readme).toContain("deleted within two hours");
    expect(readme).toContain("off by default and on per run");
  });
});
