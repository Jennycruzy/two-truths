import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { editionDomain } from "../src/lib/live-sites.ts";

describe("a visitor inside the ten-minute wait", () => {
  it("reads the domain from a saved edition path without treating the path as a URL", () => {
    expect(editionDomain("/app/site/docs.e2b.dev")).toBe("docs.e2b.dev");
    expect(editionDomain("/app/site/docs.together.ai/")).toBe("docs.together.ai");
    expect(editionDomain(null)).toBeNull();
    expect(editionDomain(undefined)).toBeNull();
    expect(editionDomain("")).toBeNull();
  });
  it("the start route never builds a URL from the edition path (that threw and answered 500)", () => {
    const src = readFileSync("src/pages/api/live/start.ts", "utf8");
    expect(src).not.toMatch(/new URL\(r\.edition/);
    expect(src).toContain("editionDomain(r.edition)");
  });
});
