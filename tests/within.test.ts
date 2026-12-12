import { describe, expect, it } from "vitest";
import { statedSpan, withinStatedRange } from "../src/core/within.ts";
import { parseValueText } from "../src/core/units.ts";

// The quotes below are the real text of the two Netlify Pro-credit pairs that the jury marked red and a person
// checked by hand and found not to be clashes.
const options = { quote: "offers other monthly credit options, from 5,000 to 20,000", valueText: "5,000 to 20,000", unit: "credits/month" };
const baseRow = { quote: "Monthly credits | 300 credits/month with credit hard limit | 1,000 credits/month with auto recharge option | 3,000 credits/month with auto recharge option", valueText: "3,000", unit: "credits/month" };
const ceiling = { quote: "with monthly credit options up to 20,000 credits", valueText: "20,000", unit: "credits" };
const oneOption = { quote: "15,000 credits", valueText: "15,000", unit: "credits" };

describe("statedSpan", () => {
  it("reads from-to, between-and, plain ranges and ceilings", () => {
    expect(statedSpan("options, from 5,000 to 20,000")).toEqual({ lo: 5000, hi: 20000, kind: "range" });
    expect(statedSpan("between 1 and 90 days")).toEqual({ lo: 1, hi: 90, kind: "range" });
    expect(statedSpan("30-90 day Retention")).toEqual({ lo: 30, hi: 90, kind: "range" });
    expect(statedSpan("options up to 20,000 credits")).toEqual({ lo: 0, hi: 20000, kind: "ceiling" });
    expect(statedSpan("3 days")).toBeNull();
  });
});

describe("withinStatedRange", () => {
  it("treats a value inside a list of options as no conflict (options from 5,000 to 20,000 vs a 15,000 row)", () => {
    expect(withinStatedRange(options, oneOption)).toBe("one side is a list of options");
    expect(withinStatedRange(oneOption, options)).toBe("one side is a list of options");
  });
  it("leaves a base value below the options to the jury (3,000 is outside 5,000 to 20,000)", () => {
    expect(withinStatedRange(options, baseRow)).toBeNull();
  });
  it("treats one option of a list as inside the stated ceiling (up to 20,000 vs 15,000)", () => {
    expect(withinStatedRange(ceiling, oneOption)).toBe("within the stated ceiling");
  });
  it("treats a single value inside a stated range as no conflict", () => {
    expect(withinStatedRange({ quote: "between 1 and 90 days", valueText: "1-90", unit: "days" }, { quote: "default 30 days", valueText: "30", unit: "days" })).toBe("within the stated range");
  });
  it("does not excuse a value outside a range when the quote is not a list of options", () => {
    expect(withinStatedRange({ quote: "retention is 30-90 days", valueText: "30-90", unit: "days" }, { quote: "7 days", valueText: "7", unit: "days" })).toBeNull();
  });
  it("leaves two single values and a different unit alone", () => {
    expect(withinStatedRange({ quote: "3 days", valueText: "3", unit: "days" }, { quote: "7 days", valueText: "7", unit: "days" })).toBeNull();
    expect(withinStatedRange({ quote: "options from 5 to 20 MB", valueText: "5-20", unit: "MB" }, { quote: "10 days", valueText: "10", unit: "days" })).toBeNull();
  });
  it("leaves a range against a range to the pair stage", () => {
    expect(withinStatedRange({ quote: "30-90 day Retention", valueText: "30-90", unit: "days" }, { quote: "between 1 and 90 days", valueText: "1-90", unit: "days" })).toBeNull();
  });
});

describe("withinStatedRange: what must not be hidden", () => {
  const f = (quote: string, valueText: string, unit = "per day") => ({ quote, valueText, unit });
  it("leaves a value outside a list of options to the jury (Free tier up to 100 a day vs 500 a day)", () => {
    expect(withinStatedRange(f("Free tier options: from 10 to 100 per day", "10 to 100"), f("the free tier allows 500 per day", "500"))).toBeNull();
    expect(withinStatedRange(f("Free tier: up to 100 per day", "100"), f("the free tier allows 500 per day", "500"))).toBeNull();
  });
  it("does not clear \"up to N\" against a smaller exact value on one plan", () => {
    expect(withinStatedRange(f("Free plan: up to 100 requests per day", "100"), f("Free plan: 50 requests per day", "50"))).toBeNull();
  });
  it("still clears a ceiling on a list of options when the other value is inside it", () => {
    expect(withinStatedRange(f("monthly credit options up to 20,000 credits", "20,000", "credits"), f("15,000 credits", "15,000", "credits"))).toBe("within the stated ceiling");
  });
  it("does not read dates as ranges", () => {
    expect(statedSpan("Since 2024-06 backups are kept 30 days")).toBeNull();
    expect(statedSpan("Updated 2025–2026")).toBeNull();
    expect(statedSpan("Released 2024-06-15")).toBeNull();
    expect(withinStatedRange(f("Since 2024-06 backups are kept 30 days", "30", "days"), f("backups are kept 7 days", "7", "days"))).toBeNull();
    expect(withinStatedRange(f("Since 2024-06 backups are kept 30 days", "7", "days"), f("backups are kept 7 days", "7", "days"))).toBeNull();
  });
  it("still reads real ranges that sit near a date", () => {
    expect(statedSpan("Since 2024 retention is 30-90 days")).toEqual({ lo: 30, hi: 90, kind: "range" });
  });
});

describe("withinStatedRange: the range must be the fact's own value", () => {
  const f = (quote: string, valueText: string, unit: string) => ({ quote, valueText, unit });
  it("ignores a range elsewhere in the quote (50 GB storage and 1-10 users vs 5 GB)", () => {
    expect(withinStatedRange(f("50 GB storage and 1-10 users", "50", "GB"), f("5 GB", "5", "GB"))).toBeNull();
  });
  it("ignores a range in brackets (100 MB, retries 1 to 200, vs 150 MB)", () => {
    expect(withinStatedRange(f("100 MB (retries 1 to 200)", "100", "MB"), f("150 MB", "150", "MB"))).toBeNull();
  });
  it("ignores an opening-hours range (hours 9-17 and 100 req/min vs 10 req/min)", () => {
    expect(withinStatedRange(f("hours 9-17 and 100 req/min", "100", "req/min"), f("10 req/min", "10", "req/min"))).toBeNull();
  });
  it("sends Free tier: up to 100 against 50 to the jury, because the tier is a plan and not a list of options", () => {
    expect(withinStatedRange(f("Free tier: up to 100 per day", "up to 100", "per day"), f("50 per day", "50", "per day"))).toBeNull();
    expect(withinStatedRange(f("Free tier: up to 100 per day", "100", "per day"), f("50 per day", "50", "per day"))).toBeNull();
  });
  it("clears up to N against one option only when the quote lists options and the value is inside", () => {
    expect(withinStatedRange(f("credit options up to 20,000 credits", "up to 20,000", "credits"), f("15,000 credits", "15,000", "credits"))).toBe("within the stated ceiling");
    expect(withinStatedRange(f("credit options up to 20,000 credits", "up to 20,000", "credits"), f("25,000 credits", "25,000", "credits"))).toBeNull();
  });
  it("clears a value inside the fact's own range", () => {
    expect(withinStatedRange(f("retention is between 1 and 90 days", "1-90", "days"), f("30 days", "30", "days"))).toBe("within the stated range");
    expect(withinStatedRange(f("choose from 5,000 to 20,000", "5,000 to 20,000", "credits"), f("15,000", "15,000", "credits"))).toBe("one side is a list of options");
  });
});

describe("rule: a range rule reads only the fact's own value, never other text in the quote", () => {
  // A small seeded generator so a failure can be replayed.
  const rng = (seed: number) => () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const pick = <T,>(r: () => number, xs: T[]): T => xs[Math.floor(r() * xs.length)];
  const noise = (r: () => number) => {
    const n = (k: number) => Math.floor(r() * k) + 1;
    return pick(r, [
      () => `${n(20)}-${n(90) + 20} users`, () => `hours ${n(9)} to ${n(8) + 9}`, () => `retries ${n(5)} to ${n(500) + 5}`,
      () => `between ${n(10)} and ${n(100) + 10} regions`, () => `from ${n(10)} to ${n(100) + 10} seats`, () => `${n(12)}-${n(12)}-${2000 + n(30)}`,
      () => `options from ${n(50)} to ${n(500) + 50}`, () => `choose ${n(4)} to ${n(8) + 4} plans`, () => `up to ${n(40)} members`,
    ])();
  };
  const f = (quote: string, valueText: string, unit = "MB") => ({ quote, valueText, unit });

  it("never clears a pair because of a range or ceiling that sits elsewhere in the quote (400 random quotes)", () => {
    const r = rng(42);
    for (let i = 0; i < 400; i++) {
      const own = Math.floor(r() * 900) + 100; // never equal to a noise number below 100 or above 560
      const other = Math.floor(r() * own);
      const sentence = pick(r, [(a: string, b: string) => `${a} ${b}`, (a: string, b: string) => `${b} (${a})`, (a: string, b: string) => `${a}; ${b}`, (a: string, b: string) => `${b} | ${a}`]);
      const q = sentence(noise(r), `${own} MB storage`);
      expect(withinStatedRange(f(q, String(own)), f(`${other} MB`, String(other))), q).toBeNull();
      expect(withinStatedRange(f(`${other} MB`, String(other)), f(q, String(own))), q).toBeNull();
    }
  });
  it("still clears a value inside the fact's own stated range, whatever else the quote holds", () => {
    const r = rng(7);
    for (let i = 0; i < 100; i++) {
      const lo = Math.floor(r() * 50) + 1;
      const hi = lo + Math.floor(r() * 500) + 10;
      const mid = Math.floor((lo + hi) / 2);
      const q = `${noise(r)}; storage is between ${lo} and ${hi} MB`;
      expect(withinStatedRange(f(q, `${lo} to ${hi}`), f(`${mid} MB`, String(mid))), q).not.toBeNull();
      expect(withinStatedRange(f(q, `${lo} to ${hi}`), f(`${hi + 1} MB`, String(hi + 1))), q).toBeNull();
    }
  });
  it("does not use a ceiling that is not the fact's own number", () => {
    expect(withinStatedRange(f("credit options up to 20,000 credits, 500 per seat", "500"), f("300 credits", "300"))).toBeNull();
  });
});

describe("four look-alike cases must not clear: the span is read at the fact's own number", () => {
  const f = (quote: string, valueText: string, unit: string) => ({ quote, valueText, unit });
  it("Pro: 100 seats; Free: up to 100 projects, select any, against 20 seats", () => {
    const q = "Pro: 100 seats; Free: up to 100 projects, select any";
    expect(withinStatedRange(f(q, "100", "seats"), f("20 seats", "20", "seats"))).toBeNull();
    expect(withinStatedRange(f(q, "up to 100", "projects"), f("20 seats", "20", "seats"))).toBeNull();
    expect(withinStatedRange(f(q, "up to 100", "projects"), f("20 projects", "20", "projects"))).toBeNull();
  });
  it("Free plan: up to 100 requests per minute. Select a region below. against 50", () => {
    expect(withinStatedRange(f("Free plan: up to 100 requests per minute. Select a region below.", "up to 100", "requests per minute"), f("50 requests per minute", "50", "requests per minute"))).toBeNull();
  });
  it("Configuration options: the request body is up to 100 MB against 10 MB", () => {
    expect(withinStatedRange(f("Configuration options: the request body is up to 100 MB", "up to 100", "MB"), f("10 MB", "10", "MB"))).toBeNull();
    expect(withinStatedRange(f("Configuration options: the request body is up to 100 MB", "100", "MB"), f("10 MB", "10", "MB"))).toBeNull();
  });
  it("a value text of 2019-2025 is a date and clears nothing, 2021 included", () => {
    expect(withinStatedRange(f("Supported 2019-2025", "2019-2025", ""), f("2021", "2021", ""))).toBeNull();
    expect(parseValueText("2019-2025")).toBeNull();
    expect(parseValueText("2024-06")).toBeNull();
    expect(parseValueText("2024-06-15")).toBeNull();
    expect(parseValueText("2,019-2,025")).not.toBeNull();
    expect(parseValueText("5-10")).toMatchObject({ qualifier: "range" });
    expect(parseValueText("1990 to 2020")).toBeNull();
  });
  it("still clears where the option word stands right before the ceiling or range", () => {
    expect(withinStatedRange(f("Credit options up to 20,000 credits", "up to 20,000", "credits"), f("15,000 credits", "15,000", "credits"))).toBe("within the stated ceiling");
    expect(withinStatedRange(f("Credit options: up to 20,000 credits", "20,000", "credits"), f("15,000 credits", "15,000", "credits"))).toBe("within the stated ceiling");
    expect(withinStatedRange(f("Choose from 5,000 to 20,000 credits", "5,000 to 20,000", "credits"), f("15,000 credits", "15,000", "credits"))).toBe("one side is a list of options");
    expect(withinStatedRange(f("Backups are kept between 1 and 90 days", "1-90", "days"), f("30 days", "30", "days"))).toBe("within the stated range");
  });
});

describe("attack: same-number ceilings and option words in other clauses never clear a pair", () => {
  const rng = (seed: number) => () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const pick = <T,>(r: () => number, xs: T[]): T => xs[Math.floor(r() * xs.length)];
  const f = (quote: string, valueText: string, unit: string) => ({ quote, valueText, unit });
  it("400 random quotes put the own number after a plain label and the option words and the same number elsewhere", () => {
    const r = rng(2026);
    for (let i = 0; i < 400; i++) {
      const own = 100 + Math.floor(r() * 800);
      const other = Math.floor(r() * own);
      const unit = pick(r, ["MB", "requests", "seats", "projects", "days"]);
      const elsewhere = pick(r, [
        `Choose a plan; up to ${own} other things`, `Select a region. Options: up to ${own} regions`, `Configuration options: ${own} to ${own + 5} workers`,
        `choose between ${own - 5} and ${own + 5} nodes`, `Credit options up to ${own} credits`, `options: ${own} credits`,
      ]);
      const mine = pick(r, [`Free: up to ${own} ${unit}`, `The body is up to ${own} ${unit}`, `Maximum ${own} ${unit}`, `${own} ${unit}`]);
      const q = pick(r, [(a: string, b: string) => `${a}; ${b}`, (a: string, b: string) => `${a}. ${b}`, (a: string, b: string) => `${a} | ${b}`, (a: string, b: string) => `${b}\\n${a}`])(elsewhere, mine);
      for (const vt of [String(own), `up to ${own}`]) {
        const got = withinStatedRange(f(q, vt, unit), f(`${other} ${unit}`, String(other), unit));
        expect(got, `${q} | ${vt}`).toBeNull();
      }
    }
  });
});
