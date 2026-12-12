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

On docs.netlify.com the engine reads 450 pages (105 from `llms.txt`, 441 from the sitemap, 450 together) and all 450 are read. The filter keeps 1,027 snippets and 148,208 of the 2,677,957 characters, about 1 character in 18. Extraction returns 1,640 facts. The pairer lists 226 pairs (94 strict, 120 loose, 12 candidates) and the jury, with the range rule below, sorts them into 3 red cards (all 3 strong) and 223 grey. All 3 red cards were checked by hand against the live pages.

The first red card is the one on the home page: Free-plan database backup retention is 3 days on the backup and billing pages and 7 days on the credit-based plans page. All three models agree. On its first full run the engine also found a second live Netlify clash that nobody had listed: Real User Monitoring on the Personal plan is "available for past 24 hours" in the plans table and 7 days on the Real User Monitoring page. It was checked by hand, like the retention clash. Two more red cards from the first run, "5,000 to 20,000" credits against "3,000" and "up to 20,000" against "15,000" on the Pro plan, were read by hand as a base amount with a list of upgrade options, so code now puts a value inside a stated range, ceiling or list of options straight to grey with no model asked.

Each red card on the check page shows one fact per quote (row label, column header and cell, with the whole table row in a details element), groups cards that share a page ("2 pages say 3 days · 1 page says 7 days"), and shows the three votes with a one-line reason each, who decided what, and the fix sentence. On a saved check a red card reads "awaiting hand check" until a person confirms it through a token-guarded route.

## Checked against real docs

`tests/fixtures/answer-key` holds the real text of 29 pages behind 16 contradictions found by hand in public docs (13 on live pages, 3 fixed after they were reported and kept as web-archive copies from before the fix), plus 10 look-alike pairs that are not contradictions (different plans, different products, "up to" against an exact number). Each page file is the bytes as fetched, compressed. The recordings next to it are the models' real answers, made once through a deploy preview and replayed offline, so `npm test` makes no model call and prints the numbers.

| Stage | Clashes found (in scope) | False alarms |
|---|---|---|
| Pair stage (strict, loose and candidate) | 14 of 14 | 0 of 10 |
| Red cards (two of three models agree) | 11 of 14 | 0 of 10 |

Of the 76 pairs and candidates the key produces, 6 go to grey by the range rule, the jury makes 17 red and the rest grey. Three of the 17 reds match no entry in the key: the same SMTP pair listed twice, and the Netlify retention pair that is a real clash. The PostHog price tier that used to be a false red no longer pairs, because volume tiers are now compared only when they start in the same place.

Jury choice, measured on the recorded key (red recall of 14, false-alarm reds of 10): the first jury of Claude Haiku 5.5, GPT-5.4 nano and Gemini 3.5 Flash-Lite found 9 of 14. Swapping in Gemini 3.8 Flash for the third seat finds 11 of 14 with 0 of 10 false alarms, at about $0.001 a pair. Sonnet 5.5 and GPT-5.4 mini as seats did not help (8 and 7 of 14 alone). Gemini 3.8 Flash alone finds 13 of 14 but also turns Workers limits for different products into reds, so it votes as one of three.

Cost: reading all of docs.netlify.com took 309 calls (521,962 tokens in, 535,951 out). The jury, its prompt checks on the key and the fix sentences took 1,498 more calls, about $0.35 or 64 credits (the gateway rate is 180 credits to the dollar). The check page shows what the jury and fix wording cost for the last site: 29 credits for Netlify. To record the answers again for a changed filter or prompt: `DEPLOY_URL=https://<preview> PROBE_TOKEN=... node scripts/record-fixtures.ts` and `node scripts/record-jury.ts`.

## Limits

- Wording-only contradictions with no number (Vectorize on the Free plan) are out of scope: the engine compares hard values.
- A clash that needs arithmetic (a Machine plus a volume adding up to a price) is out of scope.
- Three in-scope clashes are found by the pair stage but stay grey: two pages of Cloudflare script size limits that the models judge to be different measures, and one other. They are listed, not red. Red recall is 11 of 14.
- A red card is the jury's answer until a person confirms it; on saved checks it reads "awaiting hand check" until then.
- Facts the model leaves out are not compared. A follow-up pass asks again about figures no fact covers, which closed the Netlify gap, but it is not a guarantee.
