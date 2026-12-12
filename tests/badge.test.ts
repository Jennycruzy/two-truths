import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("the Netlify badge never sits over content on a phone", () => {
  const css = readFileSync("src/styles/base.css", "utf8");
  it("is placed in the flow at the end of the page on narrow screens", () => {
    const rule = /@media \(max-width: 760px\) \{\s*#nl-badge-frame,\s*#nl-hud-frame \{([^}]*)\}/.exec(css);
    expect(rule, "a narrow-screen rule for the badge frame").not.toBeNull();
    expect(rule![1]).toMatch(/position:\s*static\s*!important/);
    expect(rule![1]).toMatch(/max-width:\s*100%\s*!important/);
  });
});
