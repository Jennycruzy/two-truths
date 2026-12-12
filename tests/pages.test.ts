import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("the 404 page", () => {
  const src = readFileSync("src/pages/404.astro", "utf8");
  it("uses the site layout, so it has the same logo, themes and navigation", () => {
    expect(src).toContain('import Base from "../layouts/Base.astro"');
    expect(src).toContain("<Base ");
  });
  it("answers with status 404 and links to Play, Check and Census", () => {
    expect(src).toContain("Astro.response.status = 404");
    for (const href of ["/app/play", "/app/check", "/app/census"]) expect(src).toContain(`href="${href}"`);
  });
  it("says in plain words that the page is not here", () => {
    expect(src).toContain("This page is not here.");
  });
});
