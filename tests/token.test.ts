import { describe, expect, it } from "vitest";
import { tokenOk } from "../src/lib/token.ts";

describe("tokenOk", () => {
  it("accepts only the exact token", () => {
    expect(tokenOk("abc123", "abc123")).toBe(true);
    expect(tokenOk("abc124", "abc123")).toBe(false);
    expect(tokenOk("abc12", "abc123")).toBe(false);
  });
  it("refuses a missing token on either side", () => {
    expect(tokenOk(null, "abc123")).toBe(false);
    expect(tokenOk("abc123", undefined)).toBe(false);
    expect(tokenOk("", "")).toBe(false);
  });
});
