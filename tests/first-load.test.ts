import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

describe("the first load", () => {
  it("preloads the two fonts the first screen is set in", () => {
    const base = readFileSync("src/layouts/Base.astro", "utf8");
    expect(base).toContain('rel="preload" as="font"');
    expect(base).toContain("instrument-sans-latin-400-normal.woff2?url");
    expect(base).toContain("instrument-serif-latin-400-normal.woff2?url");
  });
  it("loads the motion library only inside page scripts, never as a blocking tag", () => {
    for (const f of ["src/layouts/Base.astro", "src/pages/index.astro"]) expect(readFileSync(f, "utf8")).not.toMatch(/<script[^>]*src=[^>]*motion/);
  });
});
