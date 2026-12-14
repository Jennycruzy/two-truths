import { describe, expect, it } from "vitest";
import { fmtNumbers, showText, splitAtValue } from "../src/lib/quote-view.ts";
import { valueText, oneFact } from "../src/lib/clash-view.ts";

describe("numbers as a reader expects them", () => {
  it("adds separators and closes up percent signs, leaving years, ports, versions and ids alone", () => {
    expect(fmtNumbers("up to 5000000 characters")).toBe("up to 5,000,000 characters");
    expect(fmtNumbers("a 5 % discount")).toBe("a 5% discount");
    expect(fmtNumbers("in 2024, port 8000, v1.2500000, id abc12345, 2024-12-01")).toBe("in 2024, port 8000, v1.2500000, id abc12345, 2024-12-01");
    expect(fmtNumbers("$1500000 a year")).toBe("$1,500,000 a year");
    expect(fmtNumbers("already 5,000,000 here")).toBe("already 5,000,000 here");
    expect(showText("\\$5000000")).toBe("$5,000,000");
  });
  it("headlines and quotes use it, and the highlight still finds the value", () => {
    expect(valueText({ value: "5000000", unit: "characters" })).toBe("5,000,000 characters");
    expect(valueText({ value: "1000", unit: "requests" })).toBe("1,000 requests");
    const f = oneFact("Max input is 5000000 characters", null, "5000000", null);
    expect(f.line).toBe("Max input is 5,000,000 characters");
    expect(splitAtValue(f.line, "5000000").hit).toBe("5,000,000");
  });
});
