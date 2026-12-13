import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

describe("the sticky header on a phone", () => {
  const css = readFileSync("src/styles/ui.css", "utf8");
  const header = css.slice(css.indexOf(".site-header {"), css.indexOf("}", css.indexOf(".site-header {")));
  it("has a solid theme background and a bottom border, with no transparency or blur that lets text show through", () => {
    expect(header).toContain("background: var(--bg);");
    expect(header).toContain("border-bottom: 1px solid var(--border)");
    expect(header).not.toMatch(/transparent|backdrop-filter/);
  });
  it("keeps scroll targets below the header: its height is measured and used as scroll padding and margin", () => {
    expect(css).toMatch(/html \{ scroll-padding-top: calc\(var\(--header-h/);
    expect(css).toMatch(/\.g-final, \.g-reveal,[^{]*\{ scroll-margin-top: calc\(var\(--header-h/);
    expect(readFileSync("src/scripts/ui.ts", "utf8")).toContain("--header-h");
  });
  it("the finish screen scrolls the result into view", () => {
    expect(readFileSync("src/scripts/play.ts", "utf8")).toContain('box.scrollIntoView({ block: "start"');
  });

  it("an element with the hidden attribute is not displayed, so an empty reveal panel takes no space", () => {
    expect(css).toMatch(/\[hidden\] \{ display: none !important; \}/);
  });
});
