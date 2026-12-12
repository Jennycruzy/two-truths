# Two Truths

Two Truths finds the places where your docs give two different answers to the same question, so your readers and the AI agents reading your docs stop getting the wrong one.

## What it is

A company changes a limit, a price or a retention period. The writer updates the main page and misses the two other pages that repeat the number. Now the docs say 3 days in one place and 7 days in another. A human reader may notice. An AI coding agent reading the docs will not: it picks one.

Two Truths reads a whole docs site, pulls out every hard fact (numbers with units: limits, prices, days, sizes, counts), lines up the facts that are about the same thing, and shows every place where they disagree. Each disagreement is quoted word for word, linked to the live page, and comes with suggested wording to make the pages agree.

The code does the checking that has to be exact: fetching pages, confirming every quote is really on the page, converting units, comparing numbers. AI models help where judgement is needed: pulling facts out of text, judging whether two facts are about the same thing, and writing fix wording. Both run through Netlify AI Gateway, and the results are kept in Netlify Database.

## Run it locally

```sh
npm install
npm run dev
npm test
```

The site is built with Astro and deployed on Netlify. Tests use Vitest.

## How a check runs

1. **Read.** The site's `llms.txt` and sitemap list the pages. Each page is read as Markdown when the site serves a `.md` copy, as HTML when it does not (`robots.txt` is followed, four pages at a time, with a pause between requests). A page that cannot be read is stored as `not_read` with a plain reason. A page whose text hash has not changed is never processed again.
2. **Filter.** Only the sentences, list items and table rows that can hold a hard fact go on: a number beside a unit, a price, a rate, a percentage, a limit word, or "unlimited". Each keeps its heading path and table header. Limit lines inside code blocks and transcripts are kept, and grids made from `div`s are read as rows.
3. **Extract.** A model returns each fact as strict JSON: subject, attribute, scope, value, unit and the quote it came from. Code throws away any fact whose quote is not word for word on the page or whose value is not in its quote. Every answer is cached by page hash, snippet hash and model.
4. **Pair.** Code lines up facts about the same thing, converts units (sizes to bytes, durations to seconds, rates to a count per second, prices to dollars), compares values, ranges, "up to" and "unlimited", and keeps the pairs that differ. A wider candidate stage adds pairs that name the same property in different words ("retention period" and "metrics data available"), through a small synonym map and the page address.
5. **Jury.** Claude Haiku 5.5, GPT 5.4 nano and Gemini 3.5 Flash-Lite each get both quotes with their page, headings and table header, and answer `{same_fact, same_scope, conflict, reason}` as strict JSON. Every vote is stored with its time and tokens, and cached by the pair's content, so the same pair is never asked twice.
6. **Red card.** A pair is red only when both quotes are verbatim on their pages (code), the values differ (code), and at least two of the three models say same fact, same scope and conflict. Three of three is strong. Every other pair that passed the code checks is grey, shown collapsed as "worded differently or different scope". Red cards get one replacement sentence worded as "make these agree", for the side fewer pages agree with. The hand-check flag is never set by the engine.

## Results

On docs.netlify.com the engine reads 450 pages (105 from `llms.txt`, 441 from the sitemap, 450 together) and all 450 are read. The filter keeps 1,027 snippets and 148,208 of the 2,677,957 characters, about 1 character in 18. Extraction returns 1,640 facts. The pairer lists 226 pairs (94 strict, 120 loose, 12 candidates) and the jury sorts them into 5 red cards (3 strong) and 221 grey.

The first red card is the one on the home page: Free-plan database backup retention is 3 days on the backup and billing pages and 7 days on the credit-based plans page. All three models agree. Each red card on the check page shows both quotes with links, the three votes with a one-line reason each, who decided what, and the fix sentence.

## Checked against real docs

`tests/fixtures/answer-key` holds the real text of 29 pages behind 16 contradictions found by hand in public docs (13 on live pages, 3 fixed after they were reported and kept as web-archive copies from before the fix), plus 10 look-alike pairs that are not contradictions (different plans, different products, "up to" against an exact number). Each page file is the bytes as fetched, compressed. The recordings next to it are the models' real answers, made once through a deploy preview and replayed offline, so `npm test` makes no model call and prints the numbers.

| Stage | Clashes found (in scope) | False alarms |
|---|---|---|
| Pair stage (strict, loose and candidate) | 14 of 14 | 0 of 10 |
| Red cards (two of three models agree) | 9 of 14 | 0 of 10 |

Of the 80 pairs and candidates the key produces, the jury makes 16 red and 64 grey. Four of the 16 reds match no entry in the key: two are the same SMTP pair listed twice, one is the Netlify retention pair, and one is a PostHog price tier pair that is probably a false red.

Cost: reading all of docs.netlify.com took 309 calls (521,962 tokens in, 535,951 out). The jury, its prompt checks on the key and the fix sentences took 1,498 more calls, about $0.35 or 64 credits (the gateway rate is 180 credits to the dollar). The check page shows what the jury and fix wording cost for the last site: 29 credits for Netlify. To record the answers again for a changed filter or prompt: `DEPLOY_URL=https://<preview> PROBE_TOKEN=... node scripts/record-fixtures.ts` and `node scripts/record-jury.ts`.

## Limits

- Wording-only contradictions with no number (Vectorize on the Free plan) are out of scope: the engine compares hard values.
- A clash that needs arithmetic (a Machine plus a volume adding up to a price) is out of scope.
- Five in-scope clashes are found by the pair stage but stay grey: two pages of Cloudflare script size limits that the models judge to be different measures, the Railway Hobby replica count (the pricing card names no plan), Railway metrics retention, the Clerk request rate and the Temporal retention range (the models read a range as containing the other). They are listed, not red.
- Two of the five Netlify red cards are two-of-three votes, and one of them looks like a list of options read as a clash; red means "the rule was met", not "hand-checked".
- Facts the model leaves out are not compared. A follow-up pass asks again about figures no fact covers, which closed the Netlify gap, but it is not a guarantee.
