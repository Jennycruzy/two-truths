// The fixes reported upstream, kept in one data file. The README table and the site both read it.
import list from "../data/upstream-fixes.json" with { type: "json" };

export interface UpstreamFix {
  key: string;
  site: string;
  where: string;
  what: string;
  /** What the README said when it was written; the site shows the live state from the tracker instead. */
  state: string;
  kind: "pr" | "forum" | "form";
  label: string;
  url: string | null;
  /** The two numbers the pages disagreed on, so the fix can be tied to its card. */
  values?: [string, string];
  /** The comment that says this pull request was taken in elsewhere, kept here too until the tracker has read it. */
  notice?: string;
  repo?: string;
  number?: number;
  /** Where a report with no pull request can be read: the feedback and the forum post. */
  links?: { label: string; url: string }[];
}

export const UPSTREAM: UpstreamFix[] = list as UpstreamFix[];

/** One README row for a fix. */
export const readmeRow = (f: UpstreamFix): string => `| ${f.where} | ${f.what} | ${f.url ? `[${f.label}](${f.url})` : f.label} | ${f.state} |`;

export const readmeTable = (fixes: UpstreamFix[] = UPSTREAM): string =>
  ["| Where | What the pages disagreed on | Fix | State |", "|---|---|---|---|", ...fixes.map(readmeRow)].join("\n");
