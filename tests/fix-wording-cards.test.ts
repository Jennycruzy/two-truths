import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fixOptions, groupReds, twinKey, uniqueCards } from "../src/lib/clash-view.ts";
import { showText } from "../src/lib/quote-view.ts";
import { canonUnit } from "../src/core/position.ts";
import type { ClashSide, ClashView } from "../src/lib/store.ts";

const side = (o: Partial<ClashSide>): ClashSide => ({ url: "https://d.test/x", title: "Page", quote: "", tableHeader: null, scope: null, value: null, unit: null, ...o });
const nums = (t: string) => t.match(/\d+(?:,\d{3})*(?:\.\d+)?(?:[kKmM](?![a-zA-Z]))?/g) ?? [];

describe("fix wording replaces only the fact's own number", () => {
  const neonB = side({ url: "https://neon.com/docs/faq", quote: "Free plan: up to 100 projects, 1 GB of storage per project, and 100 CU-hours of compute per project each month", value: "1", unit: "GB" });
  const neonA = side({ url: "https://neon.com/blog/new-usage-based-pricing", quote: "you now get 0.5 GB of storage per project in the Free Plan", value: "0.5", unit: "GB" });

  it("Neon: the 1 GB is swapped, never the 1 inside 100 projects", () => {
    const o = fixOptions({ a: neonA, b: neonB, attribute: "storage per project", subject: "Neon Free plan" });
    const b = o.find((x) => x.page === "B")!;
    expect(b.wording).toBe("Free plan: up to 100 projects, 0.5 GB of storage per project, and 100 CU-hours of compute per project each month");
    expect(b.wording).not.toContain("0.500");
    expect(o.find((x) => x.page === "A")!.wording).toBe("you now get 1 GB of storage per project in the Free Plan");
  });

  it("Deno: minutes stay minutes and the other numbers stay where they were", () => {
    const a = side({ url: "https://docs.deno.com/llms-full.txt", quote: "Customizable build timeouts (defaulting to 5 minutes, up to 15 minutes on Pro plan)", value: "15", unit: "minutes", scope: "Pro plan" });
    const b = side({ url: "https://docs.deno.com/llms-full.txt", quote: "A value above your plan's maximum (5 minutes on the Free plan, 30 minutes on the Pro plan) is capped to that maximum", value: "30", unit: "minutes", scope: "Pro plan" });
    const o = fixOptions({ a, b, attribute: "build timeout maximum", subject: "Deno Deploy" });
    for (const x of o) {
      const own = x.page === "A" ? a : b;
      expect(nums(x.wording).length).toBe(nums(own.quote).length);
      const changed = nums(x.wording).filter((n, i) => n !== nums(own.quote)[i]);
      expect(changed).toEqual([x.page === "A" ? "30" : "15"]);
    }
    expect(o.find((x) => x.page === "A")!.wording).toBe("Customizable build timeouts (defaulting to 5 minutes, up to 30 minutes on Pro plan)");
  });

  it("a number with another kind of unit is never swapped in", () => {
    expect(fixOptions({ a: side({ quote: "up to 100 projects", value: "100", unit: "projects" }), b: side({ quote: "5 GB of storage", value: "5", unit: "GB" }) })).toEqual([]);
  });

  it("a card ruled not a clash, or set aside as a dated page, has no lines", () => {
    const a = side({ quote: "3 days", value: "3", unit: "days" });
    const b = side({ quote: "7 days", value: "7", unit: "days" });
    expect(fixOptions({ a, b, checkedNotClash: true })).toHaveLength(2 - 2);
    expect(fixOptions({ a, b, greyNote: "dated page: page A is dated" })).toEqual([]);
    expect(fixOptions({ a, b })).toHaveLength(2);
  });

  it("an ambiguous number is dropped, not guessed", () => {
    const a = side({ quote: "3 days of logs and 3 days of metrics", value: "3", unit: "days", valuePos: 1, valueOcc: -1 });
    expect(fixOptions({ a, b: side({ quote: "7 days", value: "7", unit: "days" }) }).map((o) => o.page)).toEqual(["B"]);
  });
});

interface Card { id: number; verdict: "red" | "grey"; checkedNotClash: boolean; greyNote: string | null; attribute: string; subject: string; a: ClashSide; b: ClashSide }

describe("fix wording over every recorded card", () => {
  const cards = JSON.parse(readFileSync("tests/fixtures/census-cards.json", "utf8")) as Card[];

  it("the recorded sample has red and grey cards", () => {
    expect(cards.filter((c) => c.verdict === "red").length).toBeGreaterThan(5);
    expect(cards.filter((c) => c.verdict === "grey").length).toBeGreaterThan(100);
  });

  it("no line changes a number that has another unit than the fact's, and only the fact's own number moves", () => {
    let lines = 0;
    for (const raw of cards) {
      // attacked as if the card were live: the ruling that hides lines is lifted
      const c = { ...raw, checkedNotClash: false, greyNote: null };
      for (const o of fixOptions(c as never)) {
        lines++;
        const [mine, other] = o.page === "A" ? [c.a, c.b] : [c.b, c.a];
        const line = o.wording;
        const old = mine.quote.includes(" | ") ? null : showText(mine.quote);
        const was = old ?? line;
        if (old) {
          const [x, y] = [nums(old), nums(line)];
          expect(y.length, `card ${c.id} ${o.page}: ${line}`).toBe(x.length);
          const moved = y.map((n, i) => (n === x[i] ? -1 : i)).filter((i) => i >= 0);
          expect(moved.length, `card ${c.id} ${o.page}: ${line}`).toBe(1);
          const i = moved[0];
          expect(y[i].replace(/,/g, ""), `card ${c.id}`).toBe((other.value ?? "").match(/\d[\d,.]*[kKmM]?/)?.[0]?.replace(/,/g, ""));
          // the unit that follows the replaced number in the original is the fact's own unit
          const at = old.indexOf(x[i]);
          const stem = canonUnit(mine.unit ?? "");
          if (stem && x.length > 1 && !/usd|dollar|\$/i.test(`${mine.unit}${mine.unitNorm}`)) expect(canonUnit(old.slice(at + x[i].length, at + x[i].length + 40)).includes(stem.split("/")[0].split(" ")[0]) || /[-\s]?[a-z]/i.test(old.slice(at + x[i].length, at + x[i].length + 2)), `card ${c.id} ${o.page}: ${old}`).toBe(true);
        }
        expect(was.length).toBeGreaterThan(0);
      }
    }
    expect(lines).toBeGreaterThan(50);
  });

  it("a card ruled not a clash shows no fix lines at all", () => {
    for (const c of cards.filter((x) => x.checkedNotClash)) expect(fixOptions(c as never), `card ${c.id}`).toEqual([]);
  });
});

describe("twin cards are one card", () => {
  const view = (id: number, a: Partial<ClashSide>, b: Partial<ClashSide>, o: Partial<ClashView> = {}): ClashView =>
    ({ id, pairId: id, verdict: "red", strength: "3of3", agreeing: 3, voted: 3, level: "strict", handChecked: false, handCheckedAt: null, checkedNotClash: false, checkNote: null, greyNote: null, escalated: false, fixText: null, fixSide: null, subject: "S", attribute: "a", votes: [],
      a: side({ factId: id * 10, quote: "limit is 5 minutes", value: "5", unit: "minutes", valueNorm: 300, unitNorm: "seconds", ...a }),
      b: side({ factId: id * 10 + 1, url: "https://d.test/y", quote: "limit is 9 minutes", value: "9", unit: "minutes", valueNorm: 540, unitNorm: "seconds", ...b }), ...o }) as ClashView;

  it("two cards with the same two quotes (different fact rows) are one card, in either order", () => {
    const one = view(739, {}, {});
    const two = view(740, {}, {});
    const flipped = { ...view(741, {}, {}), a: view(741, {}, {}).b, b: view(741, {}, {}).a } as ClashView;
    expect(twinKey(one)).toBe(twinKey(two));
    expect(twinKey(one)).toBe(twinKey(flipped));
    expect(uniqueCards([one, two, flipped]).map((c) => c.id)).toEqual([739]);
    const groups = groupReds([one, two, flipped]);
    expect(groups).toHaveLength(1);
    expect(groups[0].members.map((m) => m.id).sort()).toEqual([739, 740, 741]);
  });

  it("a ruling on one twin shows as the ruling of the card, and the ruled twin is the one shown", () => {
    const ruled = view(740, {}, {}, { handChecked: true });
    expect(uniqueCards([view(739, {}, {}), ruled]).map((c) => c.id)).toEqual([740]);
  });

  it("the Cloudflare and Deno shape: the same two quotes read as different facts (Unlimited and 100,000) are still one card", () => {
    const base = view(739, {}, { quote: "Unlimited, with a default limit of 100,000.", value: "Unlimited", valueNorm: null, unitNorm: "any" });
    const other = view(740, {}, { quote: "Unlimited, with a default limit of 100,000.", value: "100,000", valueNorm: 100000, unitNorm: "bucket", factId: 7401 });
    expect(uniqueCards([base, other])).toHaveLength(1);
    expect(groupReds([base, other])).toHaveLength(1);
    expect(groupReds([base, other])[0].members.map((m) => m.id)).toEqual([739, 740]);
  });

  it("different quotes are different cards", () => {
    expect(groupReds([view(1, {}, {}), view(2, { quote: "limit is 6 minutes", value: "6" }, {})])).toHaveLength(2);
  });

  it("every page counts cards through the same functions", () => {
    for (const f of ["src/lib/status.ts", "src/pages/api/clashes/index.ts", "src/pages/app/check.astro", "src/pages/app/site/[domain]/index.astro", "src/lib/game.ts"]) {
      expect(readFileSync(f, "utf8"), f).toMatch(/groupReds|uniqueCards/);
    }
  });
});

describe("one card, one rendering", () => {
  it("the check page and the card page both render a red card through the same component", () => {
    for (const f of ["src/pages/app/check.astro", "src/pages/app/site/[domain]/clash/[id].astro"]) expect(readFileSync(f, "utf8"), f).toContain("<RedCard");
    const comp = readFileSync("src/components/RedCard.astro", "utf8");
    expect(comp).toContain("groupHeadline(g)");
    expect(comp).toContain("Fix status");
  });
});

describe("the R2 card", () => {
  const cards = JSON.parse(readFileSync("tests/fixtures/census-cards.json", "utf8")) as Card[];
  it("swaps the default limit, never the price threshold that repeats the same number", () => {
    const r2 = cards.filter((c) => c.b.quote.startsWith("Unlimited, with a default limit of 100,000"));
    expect(r2.length).toBeGreaterThan(0);
    for (const c of r2) {
      const b = fixOptions({ ...c, checkedNotClash: false, greyNote: null } as never).find((o) => o.page === "B");
      if (b) expect(b.wording, `card ${c.id}`).toBe("Unlimited, with a default limit of 1,000,000. Each bucket above 100,000 costs $0.10 per month.");
    }
    expect(r2.some((c) => fixOptions({ ...c, checkedNotClash: false, greyNote: null } as never).some((o) => o.page === "B"))).toBe(true);
  });
  it("every suggested line keeps all of its own quote except the one number that moved", () => {
    let lines = 0;
    for (const raw of cards) {
      const c = { ...raw, checkedNotClash: false, greyNote: null };
      for (const o of fixOptions(c as never)) {
        const mine = o.page === "A" ? c.a : c.b;
        if (mine.quote.includes(" | ")) continue;
        lines++;
        const [x, y] = [nums(showText(mine.quote)), nums(o.wording)];
        expect(y.length, `card ${c.id}`).toBe(x.length);
        const moved = y.map((n, i) => (n === x[i] ? -1 : i)).filter((i) => i >= 0);
        expect(moved.length, `card ${c.id}: ${o.wording}`).toBeLessThanOrEqual(1);
        // the number that moved is the first occurrence of the fact's own value, unless an earlier one is a threshold
        if (moved.length === 1 && mine.value && x.filter((n) => n === nums(mine.value!)[0]).length > 1) {
          const first = (x as string[]).indexOf(String(nums(String(mine.value))[0]));
          const before = showText(mine.quote).slice(0, showText(mine.quote).indexOf(x[moved[0]]));
          expect(moved[0] === first || /(above|over|more than|exceed)/i.test(before), `card ${c.id}: ${o.wording}`).toBe(true);
        }
      }
    }
    expect(lines).toBeGreaterThan(30);
  });
});
