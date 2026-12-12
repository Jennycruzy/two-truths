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

1. **Read.** The site's `llms.txt` and sitemap list the pages. Each page is read as Markdown when the site serves a `.md` copy, as HTML when it does not (`robots.txt` is followed, four pages at a time, with a pause between requests). A page that cannot be read is stored as `not_read` with a plain reason: not found, server error, blocked by robots.txt, timed out, too large, not text, or no text in the markup. A page whose text hash has not changed is never processed again.
2. **Filter.** Only the sentences, list items and table rows that can hold a hard fact go on: a number beside a unit, a price, a rate, a percentage, a limit word, or "unlimited". Each one keeps its heading path and, for a table row, its header. Lines in a code block or transcript that name a limit and its number (`250-SIZE 5242880`) are kept too, and a bare number in a list under a lead-in such as "Limits:" keeps that lead-in. Grids made from `div`s are read as rows.
3. **Extract.** A model returns each fact as strict JSON: subject, attribute, scope, value, unit and the quote it came from. Code throws away any fact whose quote is not word for word on the page or whose value is not in its quote. When the text holds a figure that no returned fact covers, the model is asked once more about just that figure. Every answer is cached by page hash, snippet hash and model, so nothing is sent twice.
4. **Pair.** Code lines up facts about the same thing (subject, attribute, scope, what the number is per), converts units (sizes to bytes, durations to seconds, rates to a count per second, prices to dollars), compares values, ranges, "up to" and "unlimited", and keeps the pairs that differ. A pair of 10 MB and 10 MiB is marked as unit wording, not as a clash.

On docs.netlify.com this reads 450 pages (105 from `llms.txt`, 441 from the sitemap, 450 together), 450 read and none unreadable. The filter keeps 1,027 snippets and 148,208 of the 2,677,957 characters, about 1 character in 18. Extraction returns 1,640 facts for 172 pages with snippets, and the pairer lists 214 pairs, among them the Free-plan database backup retention (3 days on the backup and billing pages, 7-day on the credit-based plans page), both quoted and linked.

## Checked against real docs

`tests/fixtures/answer-key` holds the real text of 29 pages behind 16 contradictions that were found by hand in public docs (13 on live pages, 3 that were fixed after they were reported and are kept as web-archive copies from before the fix), plus 10 look-alike pairs that are not contradictions (different plans, different products, "up to" against an exact number). Each page file is the bytes as fetched, compressed; `key.json` says where and when it was fetched and gives the two quotes for every clash. The recordings next to it are the model's real answers, made once through a deploy preview and replayed offline, so the test makes no model call.

`npm test` prints the result:

| | |
|---|---|
| Clashes found | 12 of 16 |
| False alarms | 0 of 10 |

The four it does not find, and why:

- **Cloudflare, Vectorize on Workers Free.** One page says "only available on the Workers paid plan", the other lists Free and Paid. There is no number in either sentence, and the filter keeps only text with a hard value.
- **Fly.io, the Heroku guide.** The guide's $3.44 for a database server is stale; showing that takes arithmetic (a Machine at $2.19 plus 10 GB of volume at $0.15), and the two facts are about different things.
- **Railway, metrics retention.** The model words the same measure two ways ("retention period" and "metrics data available") that share no word.
- **Temporal Cloud retention.** The table says "Temporal Cloud" and the limits page says "Namespace"; the scope "Temporal Cloud" appears only in the page title.

Changes made after the first replay (7 of 16, 2 of 10): a number over a counted noun (`50/request`) passes the filter; the pairer compares counts named with and without their noun (`subrequests per request` and `per request`), reads `requests per 10 seconds` as a rate, treats volume tiers such as "above 1 million" and "1,000,001 – 2,000,000" as one scope when they overlap, pairs facts that share a subject and a scope but word the attribute differently, no longer treats `Workers Free` and `Workers Paid` as one scope because they share a word, skips a general rule when its quote names an exception, and keeps "storage per account" apart from "storage per object". The misses above are what was left.

To record the answers again for a changed filter or prompt: `DEPLOY_URL=https://<preview> PROBE_TOKEN=... node scripts/record-fixtures.ts [page-id ...]`.

## Cost

Facts are extracted with `claude-haiku-5-5` through Netlify AI Gateway. Reading all of docs.netlify.com took 309 calls, 521,962 tokens in and 535,951 out: about $0.32, or 58 credits (the gateway rate is 180 credits to the dollar). That includes recording the answer-key pages.
