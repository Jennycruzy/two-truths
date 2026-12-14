import { describe, expect, it } from "vitest";
import { explain, fromDifferentRows, isTranslated, unescapeMd } from "../src/lib/game.ts";
import type { ClashView } from "../src/lib/store.ts";

const side = (o: Record<string, unknown>) => ({ url: "https://d.test/x", title: "Page", quote: "", tableHeader: null, scope: null, value: "1", unit: "GB", ...o });
const card = (o: Partial<ClashView> & { a?: unknown; b?: unknown }) => ({ id: 1, verdict: "grey", handChecked: false, checkedNotClash: false, checkNote: null, greyNote: null, votes: [], a: side({}), b: side({}), ...o }) as unknown as ClashView;

describe("what a round shows and deals", () => {
  it("never deals two different rows of one table", () => {
    const a = side({ quote: "Model one | 5 | 100 requests" });
    const b = side({ quote: "Model two | 5 | 200 requests" });
    expect(fromDifferentRows({ a, b } as never)).toBe(true);
    expect(fromDifferentRows({ a, b: { ...b, url: "https://d.test/other" } } as never)).toBe(false);
    expect(fromDifferentRows({ a, b: a } as never)).toBe(false);
  });
  it("skips translated pages", () => {
    expect(isTranslated("https://docs.example.com/ja/limits", "Up to 5 GB of storage per project")).toBe(true);
    expect(isTranslated("https://docs.example.com/limits", "プロジェクトごとに最大5GBのストレージが利用できます")).toBe(true);
    expect(isTranslated("https://docs.example.com/limits", "Les projets sont limités et les données des utilisateurs pour une durée de 5 jours")).toBe(true);
    expect(isTranslated("https://docs.example.com/limits", "Up to 5 GB of storage per project for the Free plan")).toBe(false);
  });
  it("strips markdown escapes", () => expect(unescapeMd("costs \\$5 per 1\\.5 GB")).toBe("costs $5 per 1.5 GB"));
  it("explains a card from its own reason, with no fixed tail that could contradict it", () => {
    const a = explain("not_clash", card({ greyNote: "dated page: page A is dated (the address has /blog), so it cannot be a current rival to a reference page." }));
    expect(a).toMatch(/^dated page: page A is dated/);
    expect(a).not.toMatch(/not answering the same question/);
    expect(explain("not_clash", card({ checkedNotClash: true, checkNote: "One is the default and the other the maximum" }))).toBe("One is the default and the other the maximum.");
    expect(explain("not_clash", card({ a: side({ scope: "Free plan" }), b: side({ scope: "Pro plan" }) }))).toMatch(/Free plan.*Pro plan/);
  });
});
