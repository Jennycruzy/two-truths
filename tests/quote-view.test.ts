import { describe, expect, it } from "vitest";
import { daysLabel, quoteSegments, seenLabel, shortUrl } from "../src/lib/quote-view.ts";

describe("quoteSegments", () => {
  it("highlights the number and dims the table pipes, keeping every character", () => {
    const q = "Free | 3 days | Backup of the most recently published deploy only";
    const segs = quoteSegments(q, 3);
    expect(segs.map((s) => s.text).join("")).toBe(q);
    expect(segs.filter((s) => s.kind === "hl").map((s) => s.text)).toEqual(["3 days"]);
    expect(segs.filter((s) => s.kind === "pipe")).toHaveLength(2);
  });
  it("highlights a hyphenated number", () => {
    const q = "3 databases, 20 active branches, 7-day backup retention";
    const segs = quoteSegments(q, 7);
    expect(segs.filter((s) => s.kind === "hl").map((s) => s.text)).toEqual(["7-day"]);
    expect(segs.map((s) => s.text).join("")).toBe(q);
  });
  it("does not highlight a number that only ends in the digit", () => {
    expect(quoteSegments("Up to 13 days", 3).some((s) => s.kind === "hl")).toBe(false);
  });
  it("returns the plain quote when the number is not in it", () => {
    expect(quoteSegments("nothing here", 7)).toEqual([{ text: "nothing here", kind: "text" }]);
  });
});

describe("labels", () => {
  it("pluralises days", () => {
    expect(daysLabel(3)).toBe("3 days");
    expect(daysLabel(1)).toBe("1 day");
  });
  it("formats the seen date in UTC", () => expect(seenLabel("2026-12-12T14:03:09.000Z")).toBe("12 Dec 2026, 14:03 UTC"));
  it("shortens a page address", () => expect(shortUrl("https://docs.netlify.com/a/b/")).toBe("docs.netlify.com/a/b"));
});
