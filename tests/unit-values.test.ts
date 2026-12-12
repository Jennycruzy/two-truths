import { describe, expect, it } from "vitest";
import { compareQuantities, isUnitWordingPair, normaliseFactValue, parseValueText } from "../src/core/units.ts";

const q = (v: string, u: string) => normaliseFactValue(v, u)!;
const cmp = (a: [string, string], b: [string, string]) => compareQuantities(q(...a), q(...b));

describe("parseValueText", () => {
  it("reads a plain number", () => expect(parseValueText("30")).toEqual({ qualifier: "exact", lo: 30, hi: 30, currency: undefined }));
  it("reads thousands separators", () => expect(parseValueText("1,000")?.lo).toBe(1000));
  it("reads decimals", () => expect(parseValueText("0.000015")?.lo).toBe(0.000015));
  it("reads a dollar amount", () => expect(parseValueText("$0.50")).toMatchObject({ lo: 0.5, currency: "$" }));
  it("reads a range with a hyphen", () => expect(parseValueText("1-90")).toMatchObject({ qualifier: "range", lo: 1, hi: 90 }));
  it("reads a range with an en dash", () => expect(parseValueText("30–90")).toMatchObject({ qualifier: "range", lo: 30, hi: 90 }));
  it("reads a range written with to", () => expect(parseValueText("1 to 64")).toMatchObject({ qualifier: "range", lo: 1, hi: 64 }));
  it("reads a range written with between", () => expect(parseValueText("between 5 and 10")).toMatchObject({ qualifier: "range", lo: 5, hi: 10 }));
  it("applies a trailing suffix to both ends of a range", () => expect(parseValueText("1-2M")).toMatchObject({ lo: 1e6, hi: 2e6 }));
  it("reads up to as a ceiling", () => expect(parseValueText("up to 10")).toMatchObject({ qualifier: "upto", lo: 10 }));
  it("reads max as a ceiling", () => expect(parseValueText("max 25")).toMatchObject({ qualifier: "upto", lo: 25 }));
  it("reads at least as a floor", () => expect(parseValueText("at least 3")).toMatchObject({ qualifier: "atleast", lo: 3 }));
  it("reads a trailing plus as a floor", () => expect(parseValueText("100+")).toMatchObject({ qualifier: "atleast", lo: 100 }));
  it("reads unlimited", () => expect(parseValueText("Unlimited")?.qualifier).toBe("unlimited"));
  it("reads no limit", () => expect(parseValueText("no limit")?.qualifier).toBe("unlimited"));
  it("reads a K suffix", () => expect(parseValueText("10K")?.lo).toBe(10_000));
  it("reads the word million", () => expect(parseValueText("2 million")?.lo).toBe(2_000_000));
  it("returns null for text with no number", () => expect(parseValueText("a few")).toBeNull());
  it("returns null for empty text", () => expect(parseValueText("  ")).toBeNull());
});

describe("normaliseFactValue", () => {
  it("converts sizes to bytes", () => expect(q("64", "MiB")).toMatchObject({ dimension: "bytes", lo: 64 * 1024 ** 2 }));
  it("converts durations to seconds", () => expect(q("7", "days")).toMatchObject({ dimension: "seconds", lo: 604800 }));
  it("converts a per-minute rate to per second", () => {
    const r = q("120", "requests per minute");
    expect(r.dimension).toBe("rate");
    expect(r.lo).toBeCloseTo(2, 10);
  });
  it("converts a range in days to seconds", () => expect(q("1-90", "days")).toMatchObject({ qualifier: "range", lo: 86400, hi: 90 * 86400 }));
  it("keeps the ceiling of up to", () => expect(q("up to 10", "MB")).toMatchObject({ qualifier: "upto", lo: 10e6 }));
  it("reads money with a per thing", () => expect(q("$0.000015", "per event")).toMatchObject({ dimension: "usd", unit: "usd/event", lo: 0.000015 }));
  it("divides a price per thousand units down to one unit", () => expect(q("$1", "per 1,000 requests").lo).toBeCloseTo(0.001, 12));
  it("reads cents as a fraction of a dollar", () => expect(q("50", "cents").lo).toBeCloseTo(0.5, 12));
  it("reads a price with a currency word in the unit", () => expect(q("5", "USD per month")).toMatchObject({ unit: "usd/month", lo: 5 }));
  it("treats a count noun as a count", () => expect(q("6", "replicas")).toMatchObject({ dimension: "count", unit: "replica" }));
  it("keeps a plain number with no unit as a count", () => expect(q("3", "")).toMatchObject({ dimension: "count", unit: "" }));
  it("reads unlimited with no unit", () => expect(q("unlimited", "")).toMatchObject({ qualifier: "unlimited", dimension: "any" }));
  it("returns null for a value with no number", () => expect(normaliseFactValue("several", "days")).toBeNull());
});

describe("compareQuantities", () => {
  it("finds 3 days and 7 days different", () => expect(cmp(["3", "days"], ["7", "days"])).toBe("differ"));
  it("finds 7 days and 168 hours the same", () => expect(cmp(["7", "days"], ["168", "hours"])).toBe("same"));
  it("finds 64 MiB and 67108864 bytes the same", () => expect(cmp(["64", "MiB"], ["67108864", "bytes"])).toBe("same"));
  it("finds 3 MB and 10 MB different", () => expect(cmp(["3", "MB"], ["10", "MB"])).toBe("differ"));
  it("finds 100 per second and 6000 per minute the same", () => {
    expect(cmp(["100", "requests per second"], ["6000", "requests per minute"])).toBe("same");
  });
  it("finds 100 per second and 200 per second different", () => {
    expect(cmp(["100", "requests per second"], ["200", "requests per second"])).toBe("differ");
  });
  it("compares ranges as ranges: 1-90 and 30-90 differ", () => expect(cmp(["1-90", "days"], ["30-90", "days"])).toBe("differ"));
  it("compares ranges as ranges: equal ranges agree", () => expect(cmp(["30-90", "days"], ["30–90", "days"])).toBe("same"));
  it("lets a number inside a range agree with it", () => expect(cmp(["7", "days"], ["1-90", "days"])).toBe("same"));
  it("finds a number outside a range different", () => expect(cmp(["100", "days"], ["1-90", "days"])).toBe("differ"));
  it("lets an exact value under an up to ceiling agree", () => expect(cmp(["5", "MB"], ["up to 10", "MB"])).toBe("same"));
  it("finds an exact value over an up to ceiling different", () => expect(cmp(["12", "MB"], ["up to 10", "MB"])).toBe("differ"));
  it("finds up to 10 and up to 10 the same", () => expect(cmp(["up to 10", "MB"], ["up to 10", "MB"])).toBe("same"));
  it("finds up to 10 and 10 the same", () => expect(cmp(["up to 10", "MB"], ["10", "MB"])).toBe("same"));
  it("finds unlimited and 10 different", () => expect(cmp(["unlimited", ""], ["10", "requests"])).toBe("differ"));
  it("finds unlimited and unlimited the same", () => expect(cmp(["no limit", ""], ["unlimited", ""])).toBe("same"));
  it("will not compare days with megabytes", () => expect(cmp(["7", "days"], ["7", "MB"])).toBe("incomparable"));
  it("will not compare prices per different things", () => expect(cmp(["$1", "per event"], ["$1", "per seat"])).toBe("incomparable"));
  it("finds the 0.000015 and 0.00005 per event prices different", () => {
    expect(cmp(["$0.000015", "per event"], ["$0.00005", "per event"])).toBe("differ");
  });
  it("compares counts of the same noun", () => expect(cmp(["5", "replicas"], ["6", "replicas"])).toBe("differ"));
  it("will not compare counts of different nouns", () => expect(cmp(["5", "replicas"], ["6", "databases"])).toBe("incomparable"));
  it("compares a count with no noun against a noun", () => expect(cmp(["5", ""], ["6", "replicas"])).toBe("differ"));
  it("compares a bare per-second rate against a named rate", () => {
    expect(cmp(["10", "per second"], ["10", "requests per second"])).toBe("same");
  });
});

describe("isUnitWordingPair", () => {
  it("flags 10 MB against 10 MiB", () => expect(isUnitWordingPair({ valueText: "10", unit: "MB" }, { valueText: "10", unit: "MiB" })).toBe(true));
  it("flags 5 GB against 5 GiB", () => expect(isUnitWordingPair({ valueText: "5", unit: "GB" }, { valueText: "5", unit: "GiB" })).toBe(true));
  it("does not flag different numbers", () => expect(isUnitWordingPair({ valueText: "10", unit: "MB" }, { valueText: "12", unit: "MiB" })).toBe(false));
  it("does not flag the same unit", () => expect(isUnitWordingPair({ valueText: "10", unit: "MB" }, { valueText: "10", unit: "MB" })).toBe(false));
  it("does not flag MB against GiB", () => expect(isUnitWordingPair({ valueText: "10", unit: "MB" }, { valueText: "10", unit: "GiB" })).toBe(false));
});
