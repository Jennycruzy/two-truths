import { describe, expect, it } from "vitest";
import { splitSentences } from "../src/core/sentences.ts";

const texts = (s: string) => splitSentences(s).map((x) => x.text);

describe("splitSentences", () => {
  it("splits two plain sentences", () => {
    expect(texts("Files can be 10 MB. Larger files fail.")).toEqual(["Files can be 10 MB.", "Larger files fail."]);
  });
  it("returns one sentence when there is no boundary", () => expect(texts("Just one sentence")).toEqual(["Just one sentence"]));
  it("does not split inside a decimal number", () => {
    expect(texts("The price is $0.50 per request. It may change.")).toEqual(["The price is $0.50 per request.", "It may change."]);
  });
  it("does not split after e.g.", () => {
    expect(texts("Use a limit, e.g. 100 requests. Done.")).toEqual(["Use a limit, e.g. 100 requests.", "Done."]);
  });
  it("does not split after i.e.", () => {
    expect(texts("The cap, i.e. 5 GB, applies. Next.")).toEqual(["The cap, i.e. 5 GB, applies.", "Next."]);
  });
  it("does not split after vs.", () => {
    expect(texts("Free vs. Pro matters. Read on.")).toEqual(["Free vs. Pro matters.", "Read on."]);
  });
  it("keeps product names with a dot together", () => {
    expect(texts("Node.js 22 is the default. Older versions work.")).toEqual(["Node.js 22 is the default.", "Older versions work."]);
  });
  it("does not split on a lowercase continuation", () => {
    expect(texts("See the docs at example.com. then continue")).toEqual(["See the docs at example.com. then continue"]);
  });
  it("splits after a question mark", () => {
    expect(texts("How long? Seven days.")).toEqual(["How long?", "Seven days."]);
  });
  it("splits when the next sentence starts with a digit", () => {
    expect(texts("Retention is short. 30 days is the maximum.")).toEqual(["Retention is short.", "30 days is the maximum."]);
  });
  it("handles a closing quote after the full stop", () => {
    expect(texts('They call it "fast." It takes 2 seconds.')).toEqual(['They call it "fast."', "It takes 2 seconds."]);
  });
  it("does not split after a single initial", () => {
    expect(texts("Send it to J. Smith for review.")).toEqual(["Send it to J. Smith for review."]);
  });
  it("reports where each sentence starts", () => {
    const s = "One. Two three.";
    for (const x of splitSentences(s)) expect(s.slice(x.offset, x.offset + x.text.length)).toBe(x.text);
  });
  it("returns nothing for empty text", () => expect(splitSentences("   ")).toEqual([]));
});
