import { describe, expect, it } from "vitest";
import { findPairs, tokens, type PairFact } from "../src/core/pair.ts";
import { normaliseFactValue } from "../src/core/units.ts";

let n = 0;
function fact(over: Partial<PairFact> & { value: string; unit: string }): PairFact {
  const { value, unit, ...rest } = over;
  return {
    id: ++n,
    pageKey: "https://x.test/a",
    quoteOffset: 0,
    subject: "Netlify Database",
    attribute: "backup retention",
    scope: "Free plan",
    valueText: value,
    unit,
    quote: `q${n}`,
    norm: normaliseFactValue(value, unit),
    ...rest,
  };
}

const pairs = (...facts: PairFact[]) => findPairs(facts);

describe("tokens", () => {
  it("drops stop words and numbers and stems plurals", () => {
    expect([...tokens("The maximum number of Buckets, 100")]).toEqual(["maximum", "bucket"]);
  });
  it("treats max and maximum as the same word", () => expect(tokens("max size")).toEqual(tokens("maximum size")));
});

describe("findPairs: the same fact on two pages", () => {
  it("pairs 3 days with 7 days for the same subject, attribute and scope", () => {
    const r = pairs(
      fact({ pageKey: "https://x.test/backup", value: "3", unit: "days", attribute: "on-schedule backup retention" }),
      fact({ pageKey: "https://x.test/plans", value: "7", unit: "days" }),
    );
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ kind: "differs", level: "strict" });
  });

  it("does not pair equal values written in different units", () => {
    expect(pairs(
      fact({ pageKey: "a", value: "7", unit: "days" }),
      fact({ pageKey: "b", value: "168", unit: "hours" }),
    )).toEqual([]);
  });

  it("does not pair equal values", () => {
    expect(pairs(fact({ pageKey: "a", value: "3", unit: "days" }), fact({ pageKey: "b", value: "3", unit: "days" }))).toEqual([]);
  });

  it("puts the facts in a stable order by page", () => {
    const r = pairs(fact({ pageKey: "b", value: "7", unit: "days" }), fact({ pageKey: "a", value: "3", unit: "days" }));
    expect(r[0].a.pageKey).toBe("a");
  });
});

describe("findPairs: things that are not the same fact", () => {
  it("does not pair different plans", () => {
    expect(pairs(
      fact({ pageKey: "a", value: "3", unit: "days", scope: "Free plan" }),
      fact({ pageKey: "b", value: "30", unit: "days", scope: "Pro plan" }),
    )).toEqual([]);
  });

  it("does not pair different subjects with the same attribute", () => {
    expect(pairs(
      fact({ pageKey: "a", value: "10", unit: "MB", subject: "Workers", attribute: "maximum object size", scope: "" }),
      fact({ pageKey: "b", value: "5", unit: "MB", subject: "R2", attribute: "maximum object size", scope: "" }),
    )).toEqual([]);
  });

  it("does not pair a maximum with a minimum", () => {
    expect(pairs(
      fact({ pageKey: "a", value: "1", unit: "", attribute: "default minimum compute units" }),
      fact({ pageKey: "b", value: "4", unit: "", attribute: "default maximum compute units" }),
    )).toEqual([]);
  });

  it("does not pair on-schedule with on-publish retention as strict", () => {
    const r = pairs(
      fact({ pageKey: "a", value: "3", unit: "days", attribute: "on-schedule backup retention" }),
      fact({ pageKey: "b", value: "30", unit: "days", attribute: "on-publish backup retention" }),
    );
    expect(r.every((p) => p.level === "loose")).toBe(true);
  });

  it("does not pair quantities of different kinds", () => {
    expect(pairs(
      fact({ pageKey: "a", value: "3", unit: "days" }),
      fact({ pageKey: "b", value: "3", unit: "deploys" }),
    )).toEqual([]);
  });

  it("does not pair facts with no readable value", () => {
    expect(pairs(fact({ pageKey: "a", value: "a few", unit: "days" }), fact({ pageKey: "b", value: "7", unit: "days" }))).toEqual([]);
  });

  it("does not pair facts from the same table row", () => {
    expect(pairs(
      fact({ quoteOffset: 100, quote: "row", value: "3", unit: "days" }),
      fact({ quoteOffset: 100, quote: "row", value: "7", unit: "days" }),
    )).toEqual([]);
  });

  it("does not pair two facts close together on one page", () => {
    expect(pairs(
      fact({ quoteOffset: 100, value: "3", unit: "days" }),
      fact({ quoteOffset: 600, value: "7", unit: "days" }),
    )).toEqual([]);
  });
});

describe("findPairs: same page, far apart", () => {
  it("pairs two facts far apart on one page", () => {
    const r = pairs(fact({ quoteOffset: 100, value: "5", unit: "databases", attribute: "databases" }), fact({ quoteOffset: 9000, value: "50", unit: "databases", attribute: "databases" }));
    expect(r).toHaveLength(1);
  });
});

describe("findPairs: ranges, ceilings and unlimited", () => {
  it("compares ranges as ranges", () => {
    const r = pairs(
      fact({ pageKey: "a", value: "30-90", unit: "days", attribute: "retention", scope: "" }),
      fact({ pageKey: "b", value: "1-90", unit: "days", attribute: "retention", scope: "" }),
    );
    expect(r).toHaveLength(1);
  });

  it("does not pair up to 10 with an exact 10", () => {
    expect(pairs(
      fact({ pageKey: "a", value: "up to 10", unit: "MB", scope: "" }),
      fact({ pageKey: "b", value: "10", unit: "MB", scope: "" }),
    )).toEqual([]);
  });

  it("pairs no limit with a number", () => {
    const r = pairs(
      fact({ pageKey: "a", value: "no limit", unit: "", subject: "Dependabot", attribute: "open pull requests", scope: "" }),
      fact({ pageKey: "b", value: "10", unit: "pull requests", subject: "Dependabot", attribute: "open pull requests", scope: "" }),
    );
    expect(r).toHaveLength(1);
  });
});

describe("findPairs: unit wording", () => {
  it("marks 10 MB against 10 MiB as unit wording, not a clash", () => {
    const r = pairs(
      fact({ pageKey: "a", value: "10", unit: "MB", scope: "", attribute: "maximum upload size" }),
      fact({ pageKey: "b", value: "10", unit: "MiB", scope: "", attribute: "maximum upload size" }),
    );
    expect(r).toHaveLength(1);
    expect(r[0].kind).toBe("unit_wording");
  });
});

describe("findPairs: loose matches", () => {
  it("marks a fact with no scope against a scoped fact as loose", () => {
    const r = pairs(
      fact({ pageKey: "a", value: "3", unit: "days", scope: "" }),
      fact({ pageKey: "b", value: "7", unit: "days", scope: "Free plan" }),
    );
    expect(r).toHaveLength(1);
    expect(r[0].level).toBe("loose");
  });

  it("can be limited to strict matches", () => {
    const facts = [
      fact({ pageKey: "a", value: "3", unit: "days", scope: "" }),
      fact({ pageKey: "b", value: "7", unit: "days", scope: "Free plan" }),
    ];
    expect(findPairs(facts, { levels: ["strict"] })).toEqual([]);
  });

  it("finds every pair when three facts disagree", () => {
    const r = pairs(
      fact({ pageKey: "a", value: "3", unit: "days" }),
      fact({ pageKey: "b", value: "7", unit: "days" }),
      fact({ pageKey: "c", value: "30", unit: "days" }),
    );
    expect(r).toHaveLength(3);
  });
});
