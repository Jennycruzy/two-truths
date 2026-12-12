import { describe, expect, it } from "vitest";
import { clip, decodeEntities, findQuote, normaliseSpace, sha256Hex, words } from "../src/core/text.ts";

describe("sha256Hex", () => {
  it("matches the known digest of an empty string", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });
  it("matches the known digest of abc", () => {
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
  it("hashes the UTF-8 bytes", () => {
    expect(sha256Hex("é")).not.toBe(sha256Hex("e"));
  });
});

describe("normaliseSpace", () => {
  it("collapses runs of spaces, tabs and newlines", () => expect(normaliseSpace("a \t b\n\nc")).toBe("a b c"));
  it("treats a non-breaking space as a space", () => expect(normaliseSpace("10 MB")).toBe("10 MB"));
  it("trims both ends", () => expect(normaliseSpace("  x  ")).toBe("x"));
});

describe("decodeEntities", () => {
  it("decodes named entities", () => expect(decodeEntities("a &amp; b &lt;c&gt;")).toBe("a & b <c>"));
  it("decodes numeric entities", () => expect(decodeEntities("&#8364;5 &#x24;3")).toBe("€5 $3"));
  it("decodes the check mark used in tables", () => expect(decodeEntities("&check;")).toBe("✓"));
  it("leaves unknown entities alone", () => expect(decodeEntities("&nope;")).toBe("&nope;"));
  it("leaves an out-of-range code point alone", () => expect(decodeEntities("&#99999999;")).toBe("&#99999999;"));
});

describe("findQuote", () => {
  const page = "Free plan: backups are kept for 3 days.\nPersonal plan: 7 days. Pro plan: 30 days.";
  it("finds an exact quote and reports its position", () => {
    const m = findQuote(page, "backups are kept for 3 days");
    expect(m).not.toBeNull();
    expect(page.slice(m!.start, m!.end)).toBe("backups are kept for 3 days");
  });
  it("ignores differences in whitespace", () => {
    expect(findQuote(page, "Personal   plan:\n7 days")).not.toBeNull();
  });
  it("matches a non-breaking space on the page against a normal space in the quote", () => {
    const m = findQuote(page, "Pro plan: 30 days");
    expect(m?.text).toBe("Pro plan: 30 days");
  });
  it("matches curly quotes against straight quotes", () => {
    expect(findQuote("It’s “free”.", "It's \"free\".")).not.toBeNull();
  });
  it("matches an en dash against a hyphen in ranges", () => {
    expect(findQuote("Retention is 1–90 days.", "Retention is 1-90 days")).not.toBeNull();
  });
  it("returns null when a number was changed", () => {
    expect(findQuote(page, "backups are kept for 4 days")).toBeNull();
  });
  it("returns null for text that is not on the page", () => {
    expect(findQuote(page, "Enterprise plan")).toBeNull();
  });
  it("does not match a different case", () => {
    expect(findQuote(page, "FREE PLAN")).toBeNull();
  });
  it("returns null for an empty quote", () => expect(findQuote(page, "   ")).toBeNull());
  it("maps the position back past collapsed whitespace", () => {
    const text = "a    b   c d";
    const m = findQuote(text, "b c");
    expect(m?.text).toBe("b   c");
  });
  it("finds a quote that starts at the very beginning", () => {
    expect(findQuote(page, "Free plan")).toEqual({ start: 0, end: 9, text: "Free plan" });
  });
});

describe("words and clip", () => {
  it("lower-cases and drops punctuation", () => expect(words("Max Size: 10-MB!")).toEqual(["max", "size", "10", "mb"]));
  it("clips at a word boundary", () => expect(clip("alpha beta gamma delta", 14)).toBe("alpha beta…"));
  it("leaves short text alone", () => expect(clip("short", 20)).toBe("short"));
});
