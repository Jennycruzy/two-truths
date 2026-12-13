// The cards as plain data and plain Markdown, for agents: the JSON route, the .md copy of a card and llms.txt.
import type { ClashSide, ClashView } from "./store.ts";
import type { FixLink } from "./engagement.ts";
import { fixLine } from "./fix-view.ts";
import { fixOptions, plainTitle, sideLine, valueText } from "./clash-view.ts";

const sideJson = (s: ClashSide) => ({ page: s.title, url: s.url, quote: s.quote, line: sideLine(s).line, value: s.value, unit: s.unit, scope: s.scope });

export const cardUrl = (origin: string, domain: string, id: number) => `${origin}/app/site/${domain}/clash/${id}`;

export function clashJson(c: ClashView, origin: string, domain: string, fixes: FixLink[] = []) {
  return {
    id: c.id,
    url: cardUrl(origin, domain, c.id),
    markdown: `${cardUrl(origin, domain, c.id)}.md`,
    title: plainTitle(c),
    verdict: c.checkedNotClash ? "not_a_clash" : c.verdict,
    strength: c.strength,
    handChecked: c.handChecked,
    handCheckedAt: c.handCheckedAt,
    modelsAgreeing: { agreeing: c.agreeing, voted: c.voted },
    a: sideJson(c.a),
    b: sideJson(c.b),
    votes: c.votes.map((v) => ({ model: v.model, sameFact: v.sameFact, sameScope: v.sameScope, conflict: v.conflict, reason: v.reason })),
    whichPageShouldChange: {
      answer: "not stated by the docs",
      options: fixOptions(c).map((o) => ({ page: o.page, url: o.url, scope: o.scope, lineIfThisPageChanges: o.wording })),
    },
    fixes: fixes.map((f) => ({ url: f.url, kind: f.kind, state: fixLine(f) })),
  };
}

const quote = (s: string) => s.split("\n").map((l) => `> ${l}`).join("\n");

export function clashMarkdown(c: ClashView, origin: string, domain: string, o: { fixes?: FixLink[]; hidden?: boolean; state: string }): string {
  const lines = [
    `# ${plainTitle(c)}`,
    "",
    `${valueText(c.a)} on one page, ${valueText(c.b)} on another. Site: ${domain}. Card: ${cardUrl(origin, domain, c.id)}`,
    "",
    `Status: ${o.state}${c.voted > 0 ? `; ${c.agreeing} of ${c.voted} models agree it is the same fact in the same scope` : ""}${c.handChecked ? "; checked by hand" : ""}.`,
  ];
  if (o.hidden) lines.push("", "Readers reported that this may not be a clash. It is waiting for a person to look again.");
  for (const [name, s] of [["Page A", c.a], ["Page B", c.b]] as const) lines.push("", `## ${name}: ${s.title ?? s.url}`, "", s.url, "", quote(s.quote));
  if (c.votes.length) lines.push("", "## Votes", "", ...c.votes.map((v) => `- ${v.model}: ${v.sameFact && v.sameScope && v.conflict ? "same fact, same scope, conflict" : !v.sameFact ? "not the same fact" : !v.sameScope ? "different scope" : "no conflict"}${v.reason ? `. ${v.reason}` : ""}`));
  const options = fixOptions(c);
  if (options.length) lines.push("", "## Which page should change?", "", "The docs do not say which page is current. If a page is the one to change, its line would read:", "", ...options.map((o) => `- Page ${o.page}${o.scope ? ` (${o.scope})` : ""}: ${o.wording}`));
  if (o.fixes?.length) lines.push("", "## Fixes", "", ...o.fixes.map((f) => `- ${f.url}: ${fixLine(f)}`));
  return `${lines.join("\n")}\n`;
}

export function llmsTxt(origin: string, domains: string[]): string {
  const sites = domains.map((d) => `- [${d}](${origin}/app/site/${d}): the site desk, with every card, the pages read and not read, and the scan history. RSS: ${origin}/app/site/${d}/feed.xml`);
  return `# Two Truths

> Two Truths finds the places where one docs site gives two different answers to the same question, and shows both quotes word for word with links. Three AI models from Anthropic, OpenAI and Google vote through Netlify AI Gateway; every page, fact, vote and hand check is stored in Netlify Database.

## Pages

- [Check your docs](${origin}/app/check): how a check works and the numbers from the last site read.
- [Play](${origin}/app/play): guess which page is right.
- [Census](${origin}/app/census): the 2026 docs clash census.
${sites.join("\n")}

## For agents

- [Clashes as JSON](${origin}/api/clashes?site=docs.netlify.com): GET /api/clashes?site={domain}. By default only red cards that a person checked by hand or that all three models agreed on. Paged with offset and limit (at most 100 a page). Add all=1 to include every red and grey card. Limited to 60 requests a minute per caller.
- A Markdown copy of every card: ${origin}/app/site/{domain}/clash/{id}.md
- [Engine numbers as JSON](${origin}/api/engine/status)

## Optional

- [Source and README](https://github.com/Jennycruzy/two-truths)
`;
}
