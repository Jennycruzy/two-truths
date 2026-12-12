import { describe, expect, it } from "vitest";
import { isDecimalBinaryPair, normalizeUnit, parseQuantity, parseRate, sameQuantity } from "../src/core/units";

describe("sizes", () => {
  it("reads KB as 1000 bytes", () => expect(normalizeUnit(5, "KB")).toEqual({ dimension: "bytes", value: 5000, unit: "bytes" }));
  it("reads KiB as 1024 bytes", () => expect(normalizeUnit(5, "KiB")?.value).toBe(5120));
  it("reads MB as 1,000,000 bytes", () => expect(normalizeUnit(10, "MB")?.value).toBe(10_000_000));
  it("reads MiB as 1,048,576 bytes", () => expect(normalizeUnit(10, "MiB")?.value).toBe(10_485_760));
  it("reads GB as 1e9 bytes", () => expect(normalizeUnit(1, "GB")?.value).toBe(1e9));
  it("reads GiB as 2^30 bytes", () => expect(normalizeUnit(1, "GiB")?.value).toBe(1_073_741_824));
  it("ignores case in unit names", () => expect(normalizeUnit(2, "mb")?.value).toBe(2e6));
  it("reads plain bytes", () => expect(normalizeUnit(300, "bytes")?.value).toBe(300));
  it("treats 64 MiB and 67108864 bytes as the same size", () => {
    expect(sameQuantity(normalizeUnit(64, "MiB")!, normalizeUnit(67_108_864, "bytes")!)).toBe(true);
  });
  it("treats 10 MB and 10 MiB as different sizes", () => {
    expect(sameQuantity(normalizeUnit(10, "MB")!, normalizeUnit(10, "MiB")!)).toBe(false);
  });
});

describe("durations", () => {
  it("reads seconds", () => expect(normalizeUnit(30, "seconds")).toEqual({ dimension: "seconds", value: 30, unit: "seconds" }));
  it("reads minutes", () => expect(normalizeUnit(15, "minutes")?.value).toBe(900));
  it("reads hours", () => expect(normalizeUnit(2, "h")?.value).toBe(7200));
  it("reads days", () => expect(normalizeUnit(3, "days")?.value).toBe(259_200));
  it("reads a hyphenated 7-day as 7 days", () => expect(normalizeUnit(7, "day")?.value).toBe(604_800));
  it("treats 7 days and 168 hours as the same duration", () => {
    expect(sameQuantity(normalizeUnit(7, "days")!, normalizeUnit(168, "hours")!)).toBe(true);
  });
  it("treats 3 days and 7 days as different", () => {
    expect(sameQuantity(normalizeUnit(3, "days")!, normalizeUnit(7, "days")!)).toBe(false);
  });
  it("reads milliseconds", () => expect(normalizeUnit(500, "ms")?.value).toBe(0.5));
});

describe("rates", () => {
  it("splits requests per minute", () => expect(parseRate("requests per minute")).toEqual({ thing: "request", periodSeconds: 60 }));
  it("splits a slash form", () => expect(parseRate("req/s")).toEqual({ thing: "req", periodSeconds: 1 }));
  it("normalises per minute to per second", () => {
    expect(normalizeUnit(600, "requests per minute")).toEqual({ dimension: "rate", value: 10, unit: "request/s" });
  });
  it("treats 10 per second and 600 per minute as equal", () => {
    expect(sameQuantity(normalizeUnit(10, "requests per second")!, normalizeUnit(600, "requests per minute")!)).toBe(true);
  });
  it("treats 100 per second and 100 per minute as different", () => {
    expect(sameQuantity(normalizeUnit(100, "requests/second")!, normalizeUnit(100, "requests/minute")!)).toBe(false);
  });
  it("reads per hour rates", () => expect(normalizeUnit(3600, "requests per hour")?.value).toBe(1));
  it("reads per day rates", () => expect(normalizeUnit(86_400, "calls per day")?.value).toBe(1));
  it("returns null for text that is not a rate", () => expect(parseRate("megabytes")).toBeNull());
});

describe("money, percent and counts", () => {
  it("reads dollars", () => expect(normalizeUnit(0.5, "$")).toEqual({ dimension: "usd", value: 0.5, unit: "usd" }));
  it("reads cents as dollars", () => expect(normalizeUnit(250, "cents")?.value).toBe(2.5));
  it("reads percent", () => expect(normalizeUnit(20, "%")?.dimension).toBe("percent"));
  it("keeps counts under a singular name", () => expect(normalizeUnit(1000, "subrequests")).toEqual({ dimension: "count", value: 1000, unit: "subrequest" }));
  it("makes buckets and bucket equal", () => {
    expect(sameQuantity(normalizeUnit(1, "bucket")!, normalizeUnit(1, "buckets")!)).toBe(true);
  });
  it("turns replicas into replica", () => expect(normalizeUnit(6, "replicas")?.unit).toBe("replica"));
  it("rejects an empty unit", () => expect(normalizeUnit(5, "")).toBeNull());
  it("rejects a value that is not finite", () => expect(normalizeUnit(Number.NaN, "MB")).toBeNull());
});

describe("reading quantities from text", () => {
  it("reads a size", () => expect(parseQuantity("up to 10 MiB per file")).toEqual({ value: 10, unit: "MiB" }));
  it("reads a number with thousands separators", () => expect(parseQuantity("1,000 subrequests")).toEqual({ value: 1000, unit: "subrequests" }));
  it("reads a decimal price", () => expect(parseQuantity("costs $0.000015 per event")).toEqual({ value: 0.000015, unit: "$" }));
  it("reads a rate with a long unit", () => expect(parseQuantity("limit is 100 requests per second")).toEqual({ value: 100, unit: "requests per second" }));
  it("reads a percent", () => expect(parseQuantity("a 20% discount")).toEqual({ value: 20, unit: "%" }));
  it("returns null when there is no number", () => expect(parseQuantity("no numbers here")).toBeNull());
});

describe("size wording", () => {
  it("flags 10 MB against 10 MiB", () => expect(isDecimalBinaryPair({ value: 10, unit: "MB" }, { value: 10, unit: "MiB" })).toBe(true));
  it("does not flag different numbers", () => expect(isDecimalBinaryPair({ value: 10, unit: "MB" }, { value: 12, unit: "MiB" })).toBe(false));
  it("does not flag the same unit", () => expect(isDecimalBinaryPair({ value: 10, unit: "MB" }, { value: 10, unit: "MB" })).toBe(false));
  it("does not flag unrelated units", () => expect(isDecimalBinaryPair({ value: 10, unit: "MB" }, { value: 10, unit: "GiB" })).toBe(false));
});
