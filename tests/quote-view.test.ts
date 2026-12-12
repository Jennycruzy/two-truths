import { describe, expect, it } from "vitest";
import { agreeLabel, creditsLabel, daysLabel, JURY_LABEL, juryId, quoteSegments, seenLabel, shortUrl, splitAtValue } from "../src/lib/quote-view.ts";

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

describe("splitAtValue", () => {
  it("cuts a quote around the stated value, keeping every character", () => {
    const s = splitAtValue("Free | 3 days | Backup", "3 days");
    expect(s).toEqual({ before: "Free | ", hit: "3 days", after: " | Backup" });
    expect(s.before + s.hit + s.after).toBe("Free | 3 days | Backup");
  });
  it("matches without regard to case and leaves the quote whole when the value is not in it", () => {
    expect(splitAtValue("Up To 10 MB", "up to 10").hit).toBe("Up To 10");
    expect(splitAtValue("no figure", "7")).toEqual({ before: "no figure", hit: "", after: "" });
    expect(splitAtValue("text", null).hit).toBe("");
  });
});

describe("jury labels", () => {
  it("maps stored model names to the three seats", () => {
    expect(juryId("claude-haiku-5-5")).toBe("claude");
    expect(juryId("gpt-5.4-nano")).toBe("gpt");
    expect(juryId("gemini-3.5-flash-lite")).toBe("gemini");
    expect(JURY_LABEL.gpt).toBe("GPT");
  });
  it("words agreement and credits", () => {
    expect(agreeLabel(3, 3)).toBe("3 of 3");
    expect(agreeLabel(2, 2)).toBe("2 of 3");
    expect(creditsLabel(0)).toBe("0 credits");
    expect(creditsLabel(1.234)).toBe("1.23 credits");
    expect(creditsLabel(57.6)).toBe("58 credits");
  });
});
