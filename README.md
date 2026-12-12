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
