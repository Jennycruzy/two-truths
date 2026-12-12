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
  it("treats a base value beside a list of options as no conflict (Netlify Pro credits, 5,000 to 20,000 vs 3,000)", () => {
    expect(withinStatedRange(options, baseRow)).toBe("one side is a list of options");
    expect(withinStatedRange(baseRow, options)).toBe("one side is a list of options");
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
