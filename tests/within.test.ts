import { describe, expect, it } from "vitest";
import { statedSpan, withinStatedRange } from "../src/core/within.ts";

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
