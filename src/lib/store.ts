// Reads and writes for the engine, over the tables in the migrations. Every function takes
// the database handle, so the same code runs on Netlify Database and in offline tests.
import { clearFlags, FLAGS_TO_HIDE } from "./engagement.ts";
import type { Db } from "./db.ts";
import type { PageResult } from "./fetcher.ts";
import { buildSnippets, filterStats, FILTER_VERSION, type Snippet } from "../core/snippets.ts";
import type { VerifiedFact } from "../core/facts.ts";
import type { PairCandidate, PairFact } from "../core/pair.ts";
import { planMoves } from "./checkmove.ts";
import { placeFacts } from "../core/position.ts";
import { parseValueText, type NormQuantity } from "../core/units.ts";
import type { CallLogEntry } from "./extract.ts";
import type { JuryPair, Vote } from "../core/jury.ts";

export interface SiteInput {
  domain: string;
  source: "llms" | "sitemap" | "both";
  baseUrl: string;
  mdStyle: string | null;
  pageCount: number;
}

export async function upsertSite(db: Db, s: SiteInput): Promise<number> {
  const rows = await db.sql<{ id: number }>`
    INSERT INTO sites (domain, source, base_url, md_style, page_count, last_scan_at)
    VALUES (${s.domain}, ${s.source}, ${s.baseUrl}, ${s.mdStyle}, ${s.pageCount}, NOW())
    ON CONFLICT (domain) DO UPDATE SET
      source = EXCLUDED.source, base_url = EXCLUDED.base_url, md_style = EXCLUDED.md_style,
      page_count = EXCLUDED.page_count, last_scan_at = NOW()
    RETURNING id`;
  return rows[0].id;
}

/** What the site's docs list and how the pages to read were chosen (null label: read in full, or a live check). */
export async function setSitePlan(db: Db, siteId: number, p: { pageCount: number; label: string | null }): Promise<void> {
  await db.sql`UPDATE sites SET page_count = ${p.pageCount}, read_plan = ${p.label} WHERE id = ${siteId}`;
}

export async function startRun(db: Db, siteId: number | null, stage: "crawl" | "extract" | "pair" | "landing" | "jury", census: boolean): Promise<number> {
  const rows = await db.sql<{ id: number }>`INSERT INTO runs (site_id, stage, census) VALUES (${siteId}, ${stage}, ${census}) RETURNING id`;
  return rows[0].id;
}

export async function finishRun(db: Db, runId: number, stats: unknown): Promise<void> {
  await db.sql`UPDATE runs SET ended = NOW(), stats = ${JSON.stringify(stats)}::jsonb WHERE id = ${runId}`;
}

export interface SavedPage {
  pageId: number;
  unchanged: boolean;
  snippets: number;
}

/** Stores one fetched page. A page whose text hash has not changed is not processed again. */
export async function savePage(db: Db, siteId: number, result: PageResult, origin: string): Promise<SavedPage> {
  const existing = await db.sql<{ id: number; sha256: string | null; status: string; snippet_count: number | null; filter_version: number }>`
    SELECT id, sha256, status, snippet_count, filter_version FROM pages WHERE site_id = ${siteId} AND url = ${result.url}`;
  const prev = existing[0];

  if (!result.ok) {
    const rows = await db.sql<{ id: number }>`
      INSERT INTO pages (site_id, url, md_url, status, reason, reason_code, http_status, origin, fetched_at, sha256, title, content_kind, char_count, snippet_count, snippet_chars)
      VALUES (${siteId}, ${result.url}, ${result.mdUrl ?? null}, 'not_read', ${result.reason}, ${result.reasonCode}, ${result.httpStatus ?? null}, ${origin}, NOW(), NULL, NULL, NULL, NULL, NULL, NULL)
      ON CONFLICT (site_id, url) DO UPDATE SET
        md_url = EXCLUDED.md_url, status = 'not_read', reason = EXCLUDED.reason, reason_code = EXCLUDED.reason_code,
        http_status = EXCLUDED.http_status, origin = EXCLUDED.origin, fetched_at = NOW(), sha256 = NULL, snippet_count = NULL,
        snippet_chars = NULL, char_count = NULL, extracted_sha = NULL, extracted_model = NULL
      RETURNING id`;
    const pageId = rows[0].id;
    await db.sql`DELETE FROM snippets WHERE page_id = ${pageId}`;
    await db.sql`DELETE FROM facts WHERE page_id = ${pageId}`;
    return { pageId, unchanged: false, snippets: 0 };
  }

  if (prev && prev.status === "read" && prev.sha256 === result.sha256 && prev.filter_version === FILTER_VERSION) {
    await db.sql`UPDATE pages SET fetched_at = NOW(), http_status = ${result.httpStatus}, md_url = ${result.mdUrl ?? null}, published_on = ${result.publishedOn ?? null} WHERE id = ${prev.id}`;
    return { pageId: prev.id, unchanged: true, snippets: prev.snippet_count ?? 0 };
  }

  const snippets = buildSnippets(result.page);
  const stats = filterStats(result.page, snippets);
  const rows = await db.sql<{ id: number }>`
    INSERT INTO pages (site_id, url, md_url, sha256, fetched_at, status, reason, reason_code, http_status, title, content_kind, origin, char_count, snippet_count, snippet_chars, last_changed, filter_version, published_on)
    VALUES (${siteId}, ${result.url}, ${result.mdUrl ?? null}, ${result.sha256}, NOW(), 'read', NULL, NULL, ${result.httpStatus}, ${result.page.title}, ${result.contentKind}, ${origin}, ${stats.charsBefore}, ${stats.snippets}, ${stats.charsAfter}, NULL, ${FILTER_VERSION}, ${result.publishedOn ?? null})
    ON CONFLICT (site_id, url) DO UPDATE SET
      md_url = EXCLUDED.md_url, sha256 = EXCLUDED.sha256, fetched_at = NOW(), status = 'read', reason = NULL, reason_code = NULL,
      http_status = EXCLUDED.http_status, title = EXCLUDED.title, content_kind = EXCLUDED.content_kind, origin = EXCLUDED.origin,
      char_count = EXCLUDED.char_count, snippet_count = EXCLUDED.snippet_count, snippet_chars = EXCLUDED.snippet_chars,
      filter_version = EXCLUDED.filter_version, published_on = EXCLUDED.published_on, extracted_sha = NULL, extracted_model = NULL,
      last_changed = CASE WHEN pages.sha256 IS NOT NULL THEN NOW() ELSE pages.last_changed END
    RETURNING id`;
  const pageId = rows[0].id;
  await db.sql`DELETE FROM snippets WHERE page_id = ${pageId}`;
  await db.sql`DELETE FROM facts WHERE page_id = ${pageId} AND page_sha <> ${result.sha256}`;
  for (const s of snippets) {
    await db.sql`
      INSERT INTO snippets (page_id, page_sha, idx, hash, kind, heading_path, table_header, text, text_offset, lead)
      VALUES (${pageId}, ${result.sha256}, ${s.idx}, ${s.hash}, ${s.kind}, ${JSON.stringify(s.headingPath)}::jsonb, ${s.tableHeader ?? null}, ${s.text}, ${s.offset}, ${s.lead ?? null})`;
  }
  return { pageId, unchanged: false, snippets: snippets.length };
}

export interface CrawlSummary {
  listed: number;
  read: number;
  notRead: number;
  notReadByReason: Record<string, number>;
  snippets: number;
  charsBefore: number;
  charsAfter: number;
  reductionRatio: number;
}

export async function crawlSummary(db: Db, siteId: number): Promise<CrawlSummary> {
  const [t] = await db.sql<{ listed: number; read: number; not_read: number; snippets: number; before: number; after: number }>`
    SELECT count(*)::int AS listed,
           (count(*) FILTER (WHERE status = 'read'))::int AS read,
           (count(*) FILTER (WHERE status = 'not_read'))::int AS not_read,
           coalesce(sum(snippet_count), 0)::int AS snippets,
           coalesce(sum(char_count), 0)::int AS before,
           coalesce(sum(snippet_chars), 0)::int AS after
    FROM pages WHERE site_id = ${siteId} AND import_batch IS NULL`;
  const reasons = await db.sql<{ reason_code: string; n: number }>`
    SELECT coalesce(reason_code, 'unknown') AS reason_code, count(*)::int AS n FROM pages
    WHERE site_id = ${siteId} AND import_batch IS NULL AND status = 'not_read' GROUP BY 1 ORDER BY 2 DESC`;
  return {
    listed: t.listed,
    read: t.read,
    notRead: t.not_read,
    notReadByReason: Object.fromEntries(reasons.map((r) => [r.reason_code, r.n])),
    snippets: t.snippets,
    charsBefore: t.before,
    charsAfter: t.after,
    reductionRatio: t.after > 0 ? t.before / t.after : 0,
  };
}

export interface PagePending {
  id: number;
  url: string;
  title: string | null;
  sha: string;
}

/**
 * What a page records once extraction is complete. The suffix names the completeness pass, so pages
 * finished before that pass existed are picked up again and only their gaps are asked about.
 */
export const extractedMark = (modelKey: string): string => `${modelKey}+figures`;

export async function pendingPages(db: Db, siteId: number, modelKey: string): Promise<PagePending[]> {
  return db.sql<PagePending>`
    SELECT id, url, title, sha256 AS sha FROM pages
    WHERE site_id = ${siteId} AND status = 'read' AND coalesce(snippet_count, 0) > 0
      AND (extracted_sha IS DISTINCT FROM sha256 OR extracted_model IS DISTINCT FROM ${extractedMark(modelKey)})
    ORDER BY id`;
}

export async function loadSnippets(db: Db, pageId: number): Promise<Snippet[]> {
  const rows = await db.sql<{ idx: number; hash: string; kind: Snippet["kind"]; heading_path: string[]; table_header: string | null; text: string; text_offset: number; lead: string | null }>`
    SELECT idx, hash, kind, heading_path, table_header, text, text_offset, lead FROM snippets WHERE page_id = ${pageId} AND page_sha = (SELECT sha256 FROM pages WHERE id = ${pageId}) ORDER BY idx`;
  return rows.map((r) => ({
    idx: r.idx,
    hash: r.hash,
    kind: r.kind,
    headingPath: Array.isArray(r.heading_path) ? r.heading_path : JSON.parse(String(r.heading_path)),
    tableHeader: r.table_header ?? undefined,
    ...(r.lead ? { lead: r.lead } : {}),
    text: r.text,
    offset: r.text_offset,
  }));
}

export async function cacheGet(db: Db, pageSha: string, snippetHash: string, modelKey: string): Promise<string | null> {
  const rows = await db.sql<{ output: string }>`SELECT output FROM model_cache WHERE page_sha = ${pageSha} AND snippet_hash = ${snippetHash} AND model = ${modelKey}`;
  return rows[0]?.output ?? null;
}

export async function cachePut(db: Db, pageSha: string, snippetHash: string, modelKey: string, output: string): Promise<void> {
  await db.sql`
    INSERT INTO model_cache (page_sha, snippet_hash, model, output) VALUES (${pageSha}, ${snippetHash}, ${modelKey}, ${output})
    ON CONFLICT (page_sha, snippet_hash, model) DO NOTHING`;
}

export async function recordCall(db: Db, runId: number | null, model: string, pageId: number | null, e: CallLogEntry): Promise<void> {
  await db.sql`
    INSERT INTO model_calls (run_id, model, purpose, page_id, snippets, tokens_in, tokens_out, ms, ok, retry, note)
    VALUES (${runId}, ${model}, ${e.purpose}, ${pageId}, ${e.snippets}, ${e.tokensIn}, ${e.tokensOut}, ${e.ms}, ${e.ok}, ${e.retry}, ${e.note ?? null})`;
}

export interface CallTotals {
  calls: number;
  tokensIn: number;
  tokensOut: number;
}

export async function callTotals(db: Db, model: string): Promise<CallTotals> {
  const [r] = await db.sql<{ calls: number; tin: number; tout: number }>`
    SELECT count(*)::int AS calls, coalesce(sum(tokens_in), 0)::int AS tin, coalesce(sum(tokens_out), 0)::int AS tout
    FROM model_calls WHERE model = ${model} AND purpose = 'extract' AND import_batch IS NULL`;
  return { calls: r.calls, tokensIn: r.tin, tokensOut: r.tout };
}

export async function saveFacts(
  db: Db,
  page: { id: number; sha: string },
  modelKey: string,
  facts: (VerifiedFact & { snippetHash: string })[],
  complete: boolean,
): Promise<void> {
  await db.sql`DELETE FROM facts WHERE page_id = ${page.id} AND model = ${modelKey}`;
  const headers = new Map((await db.sql<{ hash: string; table_header: string | null }>`SELECT hash, table_header FROM snippets WHERE page_id = ${page.id} AND page_sha = ${page.sha}`).map((r) => [r.hash, r.table_header]));
  const places = placeFacts(facts.map((f) => ({ quote: f.quote, valueText: f.value, unit: f.unit || "", unitNorm: f.norm?.unit ?? null, attribute: f.attribute, subject: f.subject, scope: f.scope, tableHeader: headers.get(f.snippetHash) ?? null })));
  for (const [i, f] of facts.entries()) {
    const pv = parseValueText(f.value);
    const n = f.norm;
    await db.sql`
      INSERT INTO facts (page_id, page_sha, subject, attribute, scope, value_num, unit, value_norm, unit_norm, quote, quote_offset, model,
                         value_text, value_hi, value_norm_hi, qualifier, dimension, snippet_hash, value_pos, value_occ, pos_version)
      VALUES (${page.id}, ${page.sha}, ${f.subject}, ${f.attribute}, ${f.scope || null}, ${pv?.lo ?? null}, ${f.unit || null},
              ${n?.lo ?? null}, ${n?.unit ?? null}, ${f.quote}, ${f.quoteOffset}, ${modelKey},
              ${f.value}, ${pv?.hi ?? null}, ${n?.hi ?? null}, ${n?.qualifier ?? null}, ${n?.dimension ?? null}, ${f.snippetHash}, ${places[i].pos}, ${places[i].occ}, ${POSITION_VERSION})
      ON CONFLICT DO NOTHING`;
  }
  if (complete) {
    await db.sql`UPDATE pages SET extracted_sha = ${page.sha}, extracted_model = ${extractedMark(modelKey)} WHERE id = ${page.id}`;
  }
}

interface FactRow {
  id: number;
  url: string;
  quote_offset: number;
  snippet_hash: string | null;
  title: string | null;
  heading_path: string[] | null;
  table_header: string | null;
  subject: string;
  attribute: string;
  scope: string | null;
  value_text: string | null;
  unit: string | null;
  quote: string;
  qualifier: string | null;
  dimension: string | null;
  unit_norm: string | null;
  value_norm: number | null;
  value_norm_hi: number | null;
}

export async function loadPairFacts(db: Db, siteId: number, modelKey: string): Promise<PairFact[]> {
  const rows = await db.sql<FactRow>`
    SELECT f.id, p.url, p.title, f.quote_offset, f.subject, f.attribute, f.scope, f.value_text, f.unit, f.quote, f.snippet_hash,
           sn.heading_path, sn.table_header,
           f.qualifier, f.dimension, f.unit_norm, f.value_norm, f.value_norm_hi
    FROM facts f JOIN pages p ON p.id = f.page_id
    LEFT JOIN snippets sn ON sn.page_id = f.page_id AND sn.hash = f.snippet_hash AND sn.page_sha = f.page_sha
    WHERE p.site_id = ${siteId} AND f.model = ${modelKey} AND f.page_sha = p.sha256
    ORDER BY f.id`;
  return rows.map((r) => ({
    id: r.id,
    pageKey: r.url,
    quoteOffset: r.quote_offset ?? 0,
    subject: r.subject,
    attribute: r.attribute,
    scope: r.scope ?? "",
    valueText: r.value_text ?? "",
    unit: r.unit ?? "",
    quote: r.quote,
    snippet: r.snippet_hash ?? undefined,
    pageTitle: r.title ?? undefined,
    pageUrl: r.url,
    headingPath: r.heading_path ?? [],
    tableHeader: r.table_header ?? undefined,
    norm:
      r.dimension && r.qualifier && r.value_norm !== null
        ? ({ qualifier: r.qualifier, lo: Number(r.value_norm), hi: Number(r.value_norm_hi ?? r.value_norm), dimension: r.dimension, unit: r.unit_norm ?? "" } as NormQuantity)
        : null,
  }));
}

/** Removes pairs nobody has judged yet, so a re-run replaces them instead of piling up. */
export async function clearUnjudgedPairs(db: Db, siteId: number): Promise<void> {
  await db.sql`DELETE FROM pairs WHERE site_id = ${siteId} AND NOT EXISTS (SELECT 1 FROM clashes c WHERE c.pair_id = pairs.id)`;
}

/**
 * Replaces the site's unjudged pairs with the given ones in one statement: new pairs are added, changed ones updated, and
 * unjudged pairs that are no longer found removed. Pairs with a verdict are never removed here. Either all of it
 * happens or none of it.
 */
/** `keepOthers`: for a run that stopped early, add what was found and leave the stored pairs that were not reached alone. */
export async function replacePairs(db: Db, siteId: number, pairs: PairCandidate[], opts: { keepOthers?: boolean } = {}): Promise<{ stored: number }> {
  // the same two facts can be lined up twice (by two keys); one statement may not write a pair twice, so the first one found is kept
  const seen = new Set<string>();
  const rows = pairs.flatMap((p) => {
    const [x, y] = Number(p.a.id) < Number(p.b.id) ? [p.a, p.b] : [p.b, p.a];
    const key = `${Number(x.id)}:${Number(y.id)}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ a: Number(x.id), b: Number(y.id), differs: p.kind === "differs", kind: p.kind, level: p.level, note: p.note }];
  });
  const [r] = await db.sql<{ stored: number }>`
    WITH input AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS x(a int, b int, differs boolean, kind text, level text, note text)
    ), up AS (
      INSERT INTO pairs (fact_a, fact_b, values_differ, kind, match_level, note, site_id)
      SELECT a, b, differs, kind, level, note, ${siteId} FROM input
      ON CONFLICT (fact_a, fact_b) DO UPDATE SET values_differ = EXCLUDED.values_differ, kind = EXCLUDED.kind, match_level = EXCLUDED.match_level, note = EXCLUDED.note, site_id = EXCLUDED.site_id
      RETURNING id
    ), del AS (
      DELETE FROM pairs WHERE site_id = ${siteId} AND NOT ${opts.keepOthers === true} AND NOT EXISTS (SELECT 1 FROM clashes c WHERE c.pair_id = pairs.id)
        AND NOT EXISTS (SELECT 1 FROM input i WHERE i.a = pairs.fact_a AND i.b = pairs.fact_b)
      RETURNING id
    )
    SELECT (SELECT count(*) FROM up)::int AS stored`;
  return { stored: r.stored };
}

export async function savePairs(db: Db, siteId: number, pairs: PairCandidate[]): Promise<{ stored: number }> {
  let stored = 0;
  for (const p of pairs) {
    const [x, y] = Number(p.a.id) < Number(p.b.id) ? [p.a, p.b] : [p.b, p.a];
    await db.sql`
      INSERT INTO pairs (fact_a, fact_b, values_differ, kind, match_level, note, site_id)
      VALUES (${x.id}, ${y.id}, ${p.kind === "differs"}, ${p.kind}, ${p.level}, ${p.note}, ${siteId})
      ON CONFLICT (fact_a, fact_b) DO UPDATE SET values_differ = EXCLUDED.values_differ, kind = EXCLUDED.kind, match_level = EXCLUDED.match_level, note = EXCLUDED.note, site_id = EXCLUDED.site_id`;
    stored++;
  }
  return { stored };
}

export interface StoredPair {
  id: number;
  kind: string;
  level: string;
  note: string | null;
  aUrl: string;
  aQuote: string;
  aValue: string;
  aUnit: string | null;
  aScope: string | null;
  aAttribute: string;
  bUrl: string;
  bQuote: string;
  bValue: string;
  bUnit: string | null;
  bScope: string | null;
  bAttribute: string;
}

export async function listPairs(db: Db, siteId: number, page: { offset: number; limit: number } = { offset: 0, limit: 1_000_000 }): Promise<StoredPair[]> {
  return db.sql<StoredPair>`
    SELECT pr.id, pr.kind, pr.match_level AS level, pr.note,
           pa.url AS "aUrl", fa.quote AS "aQuote", fa.value_text AS "aValue", fa.unit AS "aUnit", fa.scope AS "aScope", fa.attribute AS "aAttribute",
           pb.url AS "bUrl", fb.quote AS "bQuote", fb.value_text AS "bValue", fb.unit AS "bUnit", fb.scope AS "bScope", fb.attribute AS "bAttribute"
    FROM pairs pr
    JOIN facts fa ON fa.id = pr.fact_a JOIN pages pa ON pa.id = fa.page_id
    JOIN facts fb ON fb.id = pr.fact_b JOIN pages pb ON pb.id = fb.page_id
    WHERE pr.site_id = ${siteId} AND pr.import_batch IS NULL AND fa.import_batch IS NULL AND fb.import_batch IS NULL AND pa.import_batch IS NULL AND pb.import_batch IS NULL
    ORDER BY pr.id OFFSET ${page.offset} LIMIT ${page.limit}`;
}

export async function cacheDelete(db: Db, pageSha: string, snippetHash: string, modelKey: string): Promise<void> {
  await db.sql`DELETE FROM model_cache WHERE page_sha = ${pageSha} AND snippet_hash = ${snippetHash} AND model = ${modelKey}`;
}

/** Marks every page of a site as not yet extracted, so the next extract run reads them all. */
export async function clearExtractedMarks(db: Db, siteId: number): Promise<void> {
  await db.sql`UPDATE pages SET extracted_sha = NULL, extracted_model = NULL WHERE site_id = ${siteId}`;
}

export interface QueuedPair {
  pairId: number;
  level: string;
  factA: number;
  factB: number;
  pair: JuryPair;
  judged: boolean;
  handChecked: boolean;
  /** The dates the two pages say they were published, from their metadata. */
  publishedA?: string | null;
  publishedB?: string | null;
  /** A pair a hand check ruled on. */
  handKind?: string | null;
}

interface QueueRow {
  a_pub: string | null;
  b_pub: string | null;
  pair_id: number;
  level: string | null;
  fact_a: number;
  fact_b: number;
  judged: boolean;
  hand: boolean;
  a_url: string; a_title: string | null; a_path: string[] | null; a_header: string | null; a_quote: string; a_subject: string; a_attribute: string; a_scope: string | null; a_value: string | null; a_unit: string | null; a_vn: number | null; a_un: string | null;
  b_url: string; b_title: string | null; b_path: string[] | null; b_header: string | null; b_quote: string; b_subject: string; b_attribute: string; b_scope: string | null; b_value: string | null; b_unit: string | null; b_vn: number | null; b_un: string | null;
}

/** Every pair whose values differ, with the context the jury is shown. Pairs of unit wording are not clashes and are left out. */
export async function loadJuryQueue(db: Db, siteId: number): Promise<QueuedPair[]> {
  const rows = await db.sql<QueueRow>`
    SELECT pr.id AS pair_id, pr.match_level AS level, pr.fact_a, pr.fact_b,
           EXISTS (SELECT 1 FROM clashes c WHERE c.pair_id = pr.id) AS judged,
           EXISTS (SELECT 1 FROM clashes c WHERE c.pair_id = pr.id AND c.hand_checked_at IS NOT NULL) AS hand,
           pa.published_on::text AS a_pub, pb.published_on::text AS b_pub,
           pa.url AS a_url, pa.title AS a_title, sa.heading_path AS a_path, sa.table_header AS a_header, fa.quote AS a_quote, fa.subject AS a_subject, fa.attribute AS a_attribute, fa.scope AS a_scope, fa.value_text AS a_value, fa.unit AS a_unit, fa.value_norm AS a_vn, fa.unit_norm AS a_un,
           pb.url AS b_url, pb.title AS b_title, sb.heading_path AS b_path, sb.table_header AS b_header, fb.quote AS b_quote, fb.subject AS b_subject, fb.attribute AS b_attribute, fb.scope AS b_scope, fb.value_text AS b_value, fb.unit AS b_unit, fb.value_norm AS b_vn, fb.unit_norm AS b_un
    FROM pairs pr
    JOIN facts fa ON fa.id = pr.fact_a JOIN pages pa ON pa.id = fa.page_id
    JOIN facts fb ON fb.id = pr.fact_b JOIN pages pb ON pb.id = fb.page_id
    LEFT JOIN snippets sa ON sa.page_id = fa.page_id AND sa.hash = fa.snippet_hash AND sa.page_sha = fa.page_sha
    LEFT JOIN snippets sb ON sb.page_id = fb.page_id AND sb.hash = fb.snippet_hash AND sb.page_sha = fb.page_sha
    WHERE pr.site_id = ${siteId} AND pr.kind = 'differs'
    ORDER BY pr.id`;
  return rows.map((r) => ({
    pairId: r.pair_id, level: r.level ?? "strict", factA: r.fact_a, factB: r.fact_b, judged: r.judged, handChecked: r.hand, publishedA: r.a_pub, publishedB: r.b_pub,
    pair: {
      a: { url: r.a_url, title: r.a_title, headingPath: r.a_path ?? [], tableHeader: r.a_header ?? undefined, quote: r.a_quote, subject: r.a_subject, attribute: r.a_attribute, scope: r.a_scope ?? "", value: r.a_value ?? "", unit: r.a_unit ?? "" },
      b: { url: r.b_url, title: r.b_title, headingPath: r.b_path ?? [], tableHeader: r.b_header ?? undefined, quote: r.b_quote, subject: r.b_subject, attribute: r.b_attribute, scope: r.b_scope ?? "", value: r.b_value ?? "", unit: r.b_unit ?? "" },
    },
  }));
}

/**
 * Stores the votes that decided a pair and removes every other vote of that pair, so the votes on file are always exactly the
 * ones behind the verdict: judging again with a smaller jury leaves no earlier escalation vote beside it.
 */
export async function saveVotes(db: Db, pairId: number, recs: { model: string; vote: Vote | null; ms: number; tokensIn: number; tokensOut: number }[]): Promise<void> {
  const models = recs.map((r) => r.model);
  await db.sql`DELETE FROM votes WHERE pair_id = ${pairId} AND NOT (model = ANY(${models}::text[]))`;
  for (const r of recs) {
    if (!r.vote) {
      // A vote that failed this time leaves no old vote from the same model behind.
      await db.sql`DELETE FROM votes WHERE pair_id = ${pairId} AND model = ${r.model}`;
      continue;
    }
    await db.sql`
      INSERT INTO votes (pair_id, model, same_fact, same_scope, conflict, reason, ms, tokens_in, tokens_out)
      VALUES (${pairId}, ${r.model}, ${r.vote.same_fact}, ${r.vote.same_scope}, ${r.vote.conflict}, ${r.vote.reason}, ${r.ms}, ${r.tokensIn}, ${r.tokensOut})
      ON CONFLICT (pair_id, model) DO UPDATE SET same_fact = EXCLUDED.same_fact, same_scope = EXCLUDED.same_scope, conflict = EXCLUDED.conflict,
        reason = EXCLUDED.reason, ms = EXCLUDED.ms, tokens_in = EXCLUDED.tokens_in, tokens_out = EXCLUDED.tokens_out`;
  }
}

/** Stores a verdict. hand_checked is never set here: only a person sets it. */
export async function saveClash(
  db: Db,
  pairId: number,
  v: { verdict: "red" | "grey"; strength: "3of3" | "2of3" | null; agreeing: number; voted: number },
  fix: { sentence: string | null; side: "a" | "b"; tokensIn: number; tokensOut: number } | null,
  extra: { greyNote?: string | null; escalated?: boolean } = {},
): Promise<void> {
  await db.sql`
    INSERT INTO clashes (pair_id, verdict, strength, agreeing, voted, fix_text, fix_side, fix_tokens_in, fix_tokens_out, grey_note, escalated)
    VALUES (${pairId}, ${v.verdict}, ${v.strength}, ${v.agreeing}, ${v.voted}, ${fix?.sentence ?? null}, ${fix?.side ?? null}, ${fix?.tokensIn ?? null}, ${fix?.tokensOut ?? null}, ${extra.greyNote ?? null}, ${extra.escalated ?? false})
    ON CONFLICT (pair_id) DO UPDATE SET verdict = EXCLUDED.verdict, strength = EXCLUDED.strength, agreeing = EXCLUDED.agreeing, voted = EXCLUDED.voted,
      fix_text = EXCLUDED.fix_text, fix_side = EXCLUDED.fix_side, fix_tokens_in = EXCLUDED.fix_tokens_in, fix_tokens_out = EXCLUDED.fix_tokens_out,
      grey_note = EXCLUDED.grey_note, escalated = EXCLUDED.escalated, last_seen = NOW()`;
  await reapplyHandCheck(db, pairId);
}

/**
 * The pair's identity for a person's check: for each side the page, the verified quote, where the fact's OWN number sits in
 * that quote (found by code, by the unit that follows it; the occurrence index when several fit equally), the number and its
 * unit as code reads them, the two sides in a fixed order. No attribute, scope or value wording from a model is in it, so a
 * re-read with a reworded answer puts each check back, and two facts that share one quote and one number ("100 requests per
 * minute and 100 MB of storage") stay apart because their units sit after different occurrences.
 */
/** Bumped when the rules that place a fact's own number change; facts placed by older rules are placed again. */
export const POSITION_VERSION = 3;

const SIDE_SQL = (p: string, f: string) => `hand_check_side4(${p}.url, ${f}.quote, ${f}.value_text, ${f}.value_pos, ${f}.value_occ, ${f}.unit_norm, ${f}.attribute, ${f}.scope)`;
const PAIR_KEY_SQL = `hand_check_key(${SIDE_SQL("pa", "fa")}, ${SIDE_SQL("pb", "fb")})`;
const PAIR_KEY_V2_SQL = `hand_check_key(hand_check_side2(pa.url, fa.quote, fa.value_text), hand_check_side2(pb.url, fb.quote, fb.value_text))`;

const rawSql = <T = unknown>(db: Db, text: string, ...values: unknown[]): PromiseLike<T[]> => {
  const pieces = text.split(/\$\d+/);
  return (db.sql as unknown as (s: TemplateStringsArray, ...v: unknown[]) => PromiseLike<T[]>)(Object.assign([...pieces], { raw: [...pieces] }) as unknown as TemplateStringsArray, ...values);
};

/**
 * Works out, by code, where each fact's own number sits in its quote, for facts saved before that was recorded. Returns how
 * many facts it filled in. Safe to repeat.
 */
export async function backfillValuePositions(db: Db, hooks: MoveHooks = {}): Promise<number> {
  let done = 0;
  // The key of every pair that has a fact to place again, taken before any place changes (kept if an earlier run stopped half way).
  await rawSql(db, `
    INSERT INTO pair_keys_before (pair_id, site_id, k)
    SELECT pr.id, pr.site_id, ${PAIR_KEY_SQL}
    FROM pairs pr JOIN facts fa ON fa.id = pr.fact_a JOIN pages pa ON pa.id = fa.page_id
    JOIN facts fb ON fb.id = pr.fact_b JOIN pages pb ON pb.id = fb.page_id
    WHERE pr.site_id IS NOT NULL AND (fa.pos_version < ${POSITION_VERSION} OR fb.pos_version < ${POSITION_VERSION})
    ON CONFLICT (pair_id) DO NOTHING`);
  for (;;) {
    const pages = await db.sql<{ page_id: number; model: string }>`SELECT DISTINCT page_id, model FROM facts WHERE pos_version < ${POSITION_VERSION} LIMIT 200`;
    if (pages.length === 0) break;
    const ids = JSON.stringify(pages.map((p) => [p.page_id, p.model]));
    const rows = await db.sql<{ id: number; page_id: number; model: string; quote: string; value_text: string | null; unit: string | null; unit_norm: string | null; attribute: string; subject: string; scope: string | null; header: string | null }>`
      SELECT f.id, f.page_id, f.model, f.quote, f.value_text, f.unit, f.unit_norm, f.attribute, f.subject, f.scope, sn.table_header AS header FROM facts f
      LEFT JOIN snippets sn ON sn.page_id = f.page_id AND sn.hash = f.snippet_hash AND sn.page_sha = f.page_sha
      WHERE (f.page_id, f.model) IN (SELECT (e->>0)::int, e->>1 FROM jsonb_array_elements(${ids}::jsonb) e) ORDER BY f.page_id, f.model, f.id`;
    const out: { id: number; pos: number; occ: number }[] = [];
    let start = 0;
    while (start < rows.length) {
      let end = start;
      while (end < rows.length && rows[end].page_id === rows[start].page_id && rows[end].model === rows[start].model) end++;
      const group = rows.slice(start, end);
      const places = placeFacts(group.map((r) => ({ quote: r.quote, valueText: r.value_text ?? "", unit: r.unit ?? "", unitNorm: r.unit_norm, attribute: r.attribute, subject: r.subject, scope: r.scope ?? "", tableHeader: r.header })));
      group.forEach((r, i) => out.push({ id: r.id, pos: places[i].pos, occ: places[i].occ }));
      start = end;
    }
    await db.sql`UPDATE facts f SET value_pos = v.pos, value_occ = v.occ, pos_version = ${POSITION_VERSION} FROM jsonb_to_recordset(${JSON.stringify(out)}::jsonb) v(id int, pos int, occ int) WHERE f.id = v.id`;
    done += out.length;
  }
  await moveChecksToNewKeys(db, hooks);
  return done;
}

export interface MoveHooks {
  /** Called after each step of a move; a test throws here to stop the run part way. */
  afterStep?: (step: string) => void;
}

/**
 * Moves each hand check from the key its pair had before its facts were placed again to the key it has now. The whole mapping
 * is worked out first (src/lib/checkmove.ts) and applied as a set, so keys that swap or chain move correctly. A check whose old
 * key now fits several pairs stays on one and is copied to the others. The only rows removed are the same ruling twice under
 * one key; a different ruling that meets another is kept (under its old key) and listed with the conflicts.
 */
async function moveChecksToNewKeys(db: Db, hooks: MoveHooks = {}): Promise<void> {
  const step = (name: string) => hooks.afterStep?.(name);
  const [pending] = await db.sql<{ n: number }>`SELECT count(*)::int AS n FROM hand_check_plan`;
  if (pending.n === 0) {
    const [t] = await db.sql<{ n: number }>`SELECT count(*)::int AS n FROM pair_keys_before`;
    if (t.n === 0) return;
    const checks = (await rawSql<{ id: number; site: number; key: string; kind: string }>(db, `SELECT h.id, h.site_id AS site, h.pair_key AS key, h.kind FROM hand_checks h ORDER BY h.id`)).map((r) => ({ ...r }));
    const mapping = await rawSql<{ id: number; k3: string }>(db, `
      WITH cur AS (
        SELECT DISTINCT bf.site_id, bf.k AS k2, ${PAIR_KEY_SQL} AS k3
        FROM pair_keys_before bf JOIN pairs pr ON pr.id = bf.pair_id
        JOIN facts fa ON fa.id = pr.fact_a JOIN pages pa ON pa.id = fa.page_id
        JOIN facts fb ON fb.id = pr.fact_b JOIN pages pb ON pb.id = fb.page_id)
      SELECT h.id, cur.k3 FROM hand_checks h JOIN cur ON cur.site_id = h.site_id AND cur.k2 = h.pair_key`);
    const targets = new Map<number, string[]>();
    for (const r of mapping) targets.set(r.id, [...(targets.get(r.id) ?? []), r.k3]);
    const plan = planMoves(checks, targets);
    const site = new Map(checks.map((c) => [c.id, c.site]));
    const rows = [
      ...plan.moves.map((m) => ({ op: "move", id: m.id, site_id: site.get(m.id), key: m.key })),
      ...plan.duplicates.map((id) => ({ op: "duplicate", id, site_id: site.get(id), key: "", kind: checks.find((c) => c.id === id)!.kind })),
      ...plan.copies.map((c) => ({ op: "copy", id: c.from, site_id: site.get(c.from), key: c.key })),
      ...plan.conflicts.map((c) => ({ op: "conflict", id: c.id, site_id: site.get(c.id), key: c.key })),
    ];
    // one statement: the plan is written and the snapshot it came from is dropped, so either both happened or neither did
    await rawSql(db, `
      WITH p AS (INSERT INTO hand_check_plan (op, id, site_id, key, kind) SELECT op, id, site_id, key, kind FROM jsonb_to_recordset($1::jsonb) v(op text, id int, site_id int, key text, kind text) ON CONFLICT DO NOTHING RETURNING 1),
      d AS (DELETE FROM pair_keys_before RETURNING 1)
      SELECT (SELECT count(*) FROM p) AS planned, (SELECT count(*) FROM d) AS dropped`, JSON.stringify(rows));
    step("plan");
  }
  // From here every step can be run again, so a run that stopped at any point is finished by the next one.
  const own = `split_part(h.pair_key, E'\\x02', 1)`;
  // out of the way under a key of their own, so a swap or a chain never meets itself
  await rawSql(db, `UPDATE hand_checks h SET pair_key = ${own} || E'\\x02' || h.id::text WHERE h.id IN (SELECT id FROM hand_check_plan WHERE op = 'move')`);
  step("park");
  // a check that was ruled again since the plan was made is not the ruling the plan saw, and is never removed
  await rawSql(db, `DELETE FROM hand_checks h USING hand_check_plan p WHERE p.op = 'duplicate' AND p.id = h.id AND p.kind IS NOT DISTINCT FROM h.kind`);
  step("duplicates");
  // a destination that a newer check (a person's, or an import) has taken since the plan was made is not failed on: the arriving
  // check goes back to its own key and both rulings are listed
  await rawSql(db, `UPDATE hand_checks h SET pair_key = p.key FROM hand_check_plan p WHERE p.op = 'move' AND p.id = h.id
    AND NOT EXISTS (SELECT 1 FROM hand_checks x WHERE x.site_id = h.site_id AND x.pair_key = p.key AND x.id <> h.id)`);
  await rawSql(db, `INSERT INTO hand_check_conflicts (site_id, pair_key, note, kind, checked_at)
    SELECT h.site_id, p.key, 'a check moved to a new key met a different ruling there', h.kind, h.checked_at FROM hand_checks h JOIN hand_check_plan p ON p.op = 'move' AND p.id = h.id
    WHERE h.pair_key <> p.key AND NOT EXISTS (SELECT 1 FROM hand_check_conflicts c WHERE c.site_id = h.site_id AND c.pair_key = p.key AND c.kind = h.kind)`);
  await rawSql(db, `UPDATE hand_checks h SET pair_key = ${own}
    FROM hand_check_plan p WHERE p.op = 'move' AND p.id = h.id AND h.pair_key LIKE E'%\\x02%'
    AND NOT EXISTS (SELECT 1 FROM hand_checks x WHERE x.site_id = h.site_id AND x.pair_key = ${own} AND x.id <> h.id)`);
  step("move");
  await rawSql(db, `INSERT INTO hand_checks (site_id, pair_key, kind, note, checked_at) SELECT h.site_id, p.key, h.kind, h.note, h.checked_at FROM hand_checks h JOIN hand_check_plan p ON p.op = 'copy' AND p.id = h.id ON CONFLICT (site_id, pair_key) DO NOTHING`);
  step("copies");
  await rawSql(db, `INSERT INTO hand_check_conflicts (site_id, pair_key, note, kind, checked_at)
    SELECT h.site_id, p.key, 'a check moved to a new key met a different ruling there', h.kind, h.checked_at FROM hand_checks h JOIN hand_check_plan p ON p.op = 'conflict' AND p.id = h.id
    WHERE NOT EXISTS (SELECT 1 FROM hand_check_conflicts x WHERE x.site_id = h.site_id AND x.pair_key = p.key AND x.kind = h.kind)`);
  step("conflicts");
  await db.sql`DELETE FROM hand_check_plan`;
}

/**
 * Puts every check keyed the earlier way (page, quote, first place the number appears) under the key each of its clashes has
 * now. A check that matched several clashes is copied to each. A check with no clash keeps its old key until its pair is
 * found again. Nothing is deleted. Safe to repeat.
 */
export async function rekeyHandChecks(db: Db): Promise<void> {
  const [old] = await db.sql<{ n: number }>`SELECT count(*)::int AS n FROM hand_checks WHERE length(pair_key) - length(replace(pair_key, E'\t', '')) = 6`;
  if (old.n === 0) return;
  await rawSql(db, `
    WITH cur AS (
      SELECT DISTINCT pr.site_id, ${PAIR_KEY_V2_SQL} AS k2, ${PAIR_KEY_SQL} AS k3
      FROM pairs pr JOIN facts fa ON fa.id = pr.fact_a JOIN pages pa ON pa.id = fa.page_id
      JOIN facts fb ON fb.id = pr.fact_b JOIN pages pb ON pb.id = fb.page_id WHERE pr.site_id IS NOT NULL),
    m AS (
      SELECT h.id AS hid, h.site_id, h.kind, h.note, h.checked_at, cur.k3, row_number() OVER (PARTITION BY h.id ORDER BY cur.k3) AS rn
      FROM hand_checks h JOIN cur ON cur.site_id = h.site_id AND cur.k2 = h.pair_key
      WHERE length(h.pair_key) - length(replace(h.pair_key, E'\t', '')) = 6 AND cur.k3 <> cur.k2),
    copies AS (
      INSERT INTO hand_checks (site_id, pair_key, kind, note, checked_at)
      SELECT site_id, k3, kind, note, checked_at FROM m WHERE rn > 1 ON CONFLICT (site_id, pair_key) DO NOTHING RETURNING 1)
    UPDATE hand_checks h SET pair_key = m.k3 FROM m
    WHERE m.hid = h.id AND m.rn = 1
      AND NOT EXISTS (SELECT 1 FROM hand_checks x WHERE x.site_id = h.site_id AND x.pair_key = m.k3)
      AND m.hid = (SELECT min(m2.hid) FROM m m2 WHERE m2.site_id = m.site_id AND m2.k3 = m.k3 AND m2.rn = 1)`);
}

async function pairKey(db: Db, pairId: number): Promise<{ siteId: number; key: string } | null> {
  const sql = `SELECT pr.site_id AS site_id, ${PAIR_KEY_SQL} AS key FROM pairs pr
    JOIN facts fa ON fa.id = pr.fact_a JOIN pages pa ON pa.id = fa.page_id
    JOIN facts fb ON fb.id = pr.fact_b JOIN pages pb ON pb.id = fb.page_id WHERE pr.id = $1`;
  const pieces = sql.split("$1");
  const rows = await (db.sql as unknown as (s: TemplateStringsArray, ...v: unknown[]) => PromiseLike<{ site_id: number | null; key: string }[]>)(Object.assign([...pieces], { raw: [...pieces] }) as unknown as TemplateStringsArray, pairId);
  return rows[0]?.site_id ? { siteId: rows[0].site_id, key: rows[0].key } : null;
}

/** Records the checks already on clash rows in hand_checks, for rows that came in by an import. Safe to repeat. */
export async function backfillHandChecks(db: Db): Promise<void> {
  const sql = `INSERT INTO hand_checks (site_id, pair_key, kind, note, checked_at)
    SELECT pr.site_id, ${PAIR_KEY_SQL}, CASE WHEN c.checked_not_clash THEN 'not_clash' ELSE 'confirm' END, c.check_note, COALESCE(c.hand_checked_at, NOW())
    FROM clashes c JOIN pairs pr ON pr.id = c.pair_id
    JOIN facts fa ON fa.id = pr.fact_a JOIN pages pa ON pa.id = fa.page_id
    JOIN facts fb ON fb.id = pr.fact_b JOIN pages pb ON pb.id = fb.page_id
    WHERE (c.hand_checked OR c.checked_not_clash) AND pr.site_id IS NOT NULL
    ON CONFLICT (site_id, pair_key) DO NOTHING`;
  await (db.sql as unknown as (s: TemplateStringsArray) => PromiseLike<unknown>)(Object.assign([sql], { raw: [sql] }) as unknown as TemplateStringsArray);
}

/**
 * Puts a person's earlier check back on a clash after the pair was found again. A pair a person ruled out stays grey
 * with their note; a pair they confirmed and the jury still calls red is hand-checked again with the original date.
 */
export async function reapplyHandCheck(db: Db, pairId: number): Promise<void> {
  const k = await pairKey(db, pairId);
  if (!k) return;
  const [h] = await db.sql<{ kind: string; note: string | null; checked_at: Date | string }>`SELECT kind, note, checked_at FROM hand_checks WHERE site_id = ${k.siteId} AND pair_key = ${k.key}`;
  if (!h) return;
  if (h.kind === "not_clash") {
    await db.sql`UPDATE clashes SET verdict = 'grey', strength = NULL, hand_checked = FALSE, checked_not_clash = TRUE, check_note = ${h.note}, hand_checked_at = ${new Date(h.checked_at).toISOString()} WHERE pair_id = ${pairId}`;
  } else {
    await db.sql`UPDATE clashes SET hand_checked = TRUE, checked_not_clash = FALSE, check_note = NULL, hand_checked_at = ${new Date(h.checked_at).toISOString()} WHERE pair_id = ${pairId} AND verdict = 'red'`;
  }
}

/** Puts every person's check back on the clashes it belongs to, after rows came in from another database. Safe to repeat. */
export async function reapplyHandChecks(db: Db): Promise<void> {
  const joins = `FROM pairs pr
    JOIN facts fa ON fa.id = pr.fact_a JOIN pages pa ON pa.id = fa.page_id
    JOIN facts fb ON fb.id = pr.fact_b JOIN pages pb ON pb.id = fb.page_id
    JOIN hand_checks h ON h.site_id = pr.site_id AND h.pair_key = ${PAIR_KEY_SQL}
    WHERE c.pair_id = pr.id`;
  const run = (text: string) => (db.sql as unknown as (s: TemplateStringsArray) => PromiseLike<unknown>)(Object.assign([text], { raw: [text] }) as unknown as TemplateStringsArray);
  await run(`UPDATE clashes c SET verdict = 'grey', strength = NULL, hand_checked = FALSE, checked_not_clash = TRUE, check_note = h.note, hand_checked_at = h.checked_at
    ${joins} AND h.kind = 'not_clash' AND NOT c.checked_not_clash`);
  await run(`UPDATE clashes c SET hand_checked = TRUE, checked_not_clash = FALSE, check_note = NULL, hand_checked_at = h.checked_at
    ${joins} AND h.kind = 'confirm' AND c.verdict = 'red' AND NOT c.hand_checked AND NOT c.checked_not_clash`);
}

/**
 * A check belongs to the contradiction, not to one row: every clash with the same key (the same two facts read twice, by two
 * models or after a re-read) takes the same check. Called after a person checks a card.
 */
export async function applyHandCheckToKey(db: Db, siteId: number, key: string, check: { kind: "confirm" } | { kind: "not_clash"; note: string }, at: string): Promise<void> {
  const sql = `SELECT c.id AS id FROM clashes c JOIN pairs pr ON pr.id = c.pair_id
    JOIN facts fa ON fa.id = pr.fact_a JOIN pages pa ON pa.id = fa.page_id
    JOIN facts fb ON fb.id = pr.fact_b JOIN pages pb ON pb.id = fb.page_id
    WHERE pr.site_id = $1 AND ${PAIR_KEY_SQL} = $2`;
  const run = (text: string, ...v: unknown[]) => (db.sql as unknown as (s: TemplateStringsArray, ...v: unknown[]) => PromiseLike<{ id: number }[]>)(Object.assign(text.split(/\$\d+/), { raw: text.split(/\$\d+/) }) as unknown as TemplateStringsArray, ...v);
  const ids = (await run(sql, siteId, key)).map((r) => r.id);
  if (ids.length === 0) return;
  if (check.kind === "confirm") {
    await db.sql`UPDATE clashes SET hand_checked = TRUE, checked_not_clash = FALSE, check_note = NULL, hand_checked_at = ${at} WHERE id = ANY(${ids}::int[]) AND verdict = 'red'`;
  } else {
    await db.sql`UPDATE clashes SET verdict = 'grey', strength = NULL, hand_checked = FALSE, checked_not_clash = TRUE, check_note = ${check.note}, hand_checked_at = ${at} WHERE id = ANY(${ids}::int[])`;
  }
}

/**
 * The two quotes of a clash, each with its page and folded, the sides in a fixed order: the card as a reader sees it. Clashes with
 * the same signature are twins.
 */
const TWIN_SIG_SQL = (() => {
  const side = (p: string, f: string) => `(${p}.url || '|' || lower(regexp_replace(${f}.quote, '\\s+', ' ', 'g')) || CASE WHEN cardinality(string_to_array(${f}.quote, ' | ')) >= 3 THEN '|' || coalesce(${f}.value_text, '') ELSE '' END)`;
  return `(least(${side("pa", "fa")}, ${side("pb", "fb")}) || '~~' || greatest(${side("pa", "fa")}, ${side("pb", "fb")}))`;
})();

/**
 * A person's ruling covers the card's twins: clashes with the same two quotes that are tied to the ruled one by a fact row they
 * share (one fact row on either side, in either order, directly or through another twin). A twin that already has a ruling of its
 * own keeps it. A ruling that a twin is not a clash outweighs a confirmation. Two facts that merely share a quote and a number
 * ("100 requests per minute and 100 MB of storage") share no fact row and stay apart. Returns how many clashes took a ruling.
 * Safe to repeat.
 */
export async function spreadHandChecksToTwins(db: Db, siteId: number): Promise<number> {
  const id = Math.trunc(Number(siteId));
  const run = <T,>(text: string) => (db.sql as unknown as (s: TemplateStringsArray) => PromiseLike<T[]>)(Object.assign([text], { raw: [text] }) as unknown as TemplateStringsArray);
  const rows = await run<{ id: number; sig: string; fa: number; fb: number; verdict: string; hand: boolean; nc: boolean; note: string | null; at: Date | string | null; key: string }>(`
    SELECT c.id, ${TWIN_SIG_SQL} AS sig, fa.id AS fa, fb.id AS fb, c.verdict, c.hand_checked AS hand, c.checked_not_clash AS nc, c.check_note AS note, c.hand_checked_at AS at, ${PAIR_KEY_SQL} AS key
    FROM clashes c JOIN pairs pr ON pr.id = c.pair_id
    JOIN facts fa ON fa.id = pr.fact_a JOIN pages pa ON pa.id = fa.page_id
    JOIN facts fb ON fb.id = pr.fact_b JOIN pages pb ON pb.id = fb.page_id
    WHERE pr.site_id = ${id} AND c.import_batch IS NULL`);
  const bySig = new Map<string, typeof rows>();
  for (const r of rows) bySig.set(r.sig, [...(bySig.get(r.sig) ?? []), r]);
  let ruled = 0;
  for (const group of bySig.values()) {
    if (group.length < 2) continue;
    // twins tied by a shared fact row
    const parent = group.map((_, i) => i);
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    for (let i = 0; i < group.length; i++) for (let j = i + 1; j < group.length; j++) {
      if (group[i].fa === group[j].fa || group[i].fa === group[j].fb || group[i].fb === group[j].fa || group[i].fb === group[j].fb) parent[find(i)] = find(j);
    }
    const comps = new Map<number, typeof rows>();
    group.forEach((r, i) => comps.set(find(i), [...(comps.get(find(i)) ?? []), r]));
    for (const comp of comps.values()) {
      const decided = comp.filter((r) => (r.hand || r.nc) && r.at);
      if (decided.length === 0) continue;
      const src = decided.find((r) => r.nc) ?? decided[0];
      for (const r of comp) {
        if (r.hand || r.nc) continue;
        if (!src.nc && r.verdict !== "red") continue;
        const at = new Date(src.at!).toISOString();
        if (src.nc) {
          await db.sql`UPDATE clashes SET verdict = 'grey', strength = NULL, hand_checked = FALSE, checked_not_clash = TRUE, check_note = ${src.note}, hand_checked_at = ${at} WHERE id = ${r.id}`;
        } else {
          await db.sql`UPDATE clashes SET hand_checked = TRUE, checked_not_clash = FALSE, check_note = NULL, hand_checked_at = ${at} WHERE id = ${r.id}`;
        }
        await db.sql`
          INSERT INTO hand_checks (site_id, pair_key, kind, note, checked_at) VALUES (${id}, ${r.key}, ${src.nc ? "not_clash" : "confirm"}, ${src.nc ? src.note : null}, ${at})
          ON CONFLICT (site_id, pair_key) DO NOTHING`;
        ruled++;
      }
    }
  }
  return ruled;
}

export type HandAction = { action: "confirm" } | { action: "not_clash"; note: string };

/**
 * A person's verdict on a card. "confirm" marks it hand-checked with the date. "not_clash" moves it to grey with the
 * note. Only the admin route calls this; the engine never does.
 */
export async function handCheck(db: Db, clashId: number, a: HandAction): Promise<{ id: number; verdict: string; handChecked: boolean; checkedNotClash: boolean } | null> {
  const rows =
    a.action === "confirm"
      ? await db.sql<{ id: number; verdict: string; hand_checked: boolean; checked_not_clash: boolean }>`
          UPDATE clashes SET hand_checked = TRUE, hand_checked_at = NOW(), checked_not_clash = FALSE, check_note = NULL
          WHERE id = ${clashId} AND verdict = 'red' RETURNING id, verdict, hand_checked, checked_not_clash`
      : await db.sql<{ id: number; verdict: string; hand_checked: boolean; checked_not_clash: boolean }>`
          UPDATE clashes SET verdict = 'grey', strength = NULL, hand_checked = FALSE, checked_not_clash = TRUE, check_note = ${a.note}, hand_checked_at = NOW()
          WHERE id = ${clashId} RETURNING id, verdict, hand_checked, checked_not_clash`;
  const r = rows[0];
  if (!r) return null;
  // a person has looked again: reports made before this are closed and the card shows again
  await clearFlags(db, r.id);
  const [c] = await db.sql<{ pair_id: number; at: Date | string }>`SELECT pair_id, hand_checked_at AS at FROM clashes WHERE id = ${r.id}`;
  const k = await pairKey(db, c.pair_id);
  if (k) {
    await db.sql`
      INSERT INTO hand_checks (site_id, pair_key, kind, note, checked_at) VALUES (${k.siteId}, ${k.key}, ${a.action === "confirm" ? "confirm" : "not_clash"}, ${a.action === "not_clash" ? a.note : null}, ${new Date(c.at).toISOString()})
      ON CONFLICT (site_id, pair_key) DO UPDATE SET kind = EXCLUDED.kind, note = EXCLUDED.note, checked_at = EXCLUDED.checked_at`;
  }
  if (k) await applyHandCheckToKey(db, k.siteId, k.key, a.action === "confirm" ? { kind: "confirm" } : { kind: "not_clash", note: a.note }, new Date(c.at).toISOString());
  if (k) await spreadHandChecksToTwins(db, k.siteId);
  return { id: r.id, verdict: r.verdict, handChecked: r.hand_checked, checkedNotClash: r.checked_not_clash };
}

export async function juryCacheGet(db: Db, hash: string, key: string): Promise<string | null> {
  return cacheGet(db, "jury", hash, key);
}

export async function juryCachePut(db: Db, hash: string, key: string, text: string): Promise<void> {
  await cachePut(db, "jury", hash, key, text);
}

export interface ClashSide {
  /** The fact row this side is, so cards that share one fact are one card. */
  factId?: number;
  url: string;
  title: string | null;
  quote: string;
  tableHeader: string | null;
  scope: string | null;
  value: string | null;
  unit: string | null;
  /** The value after conversion by code, for comparing sides. */
  valueNorm?: number | null;
  unitNorm?: string | null;
  /** Where the fact's own number sits in the folded quote (1 plus its offset; 0 none) and which occurrence, as stored; absent when the rules that placed it are out of date. */
  valuePos?: number | null;
  valueOcc?: number | null;
}

export interface ClashView {
  id: number;
  pairId: number;
  verdict: "red" | "grey";
  strength: string | null;
  agreeing: number;
  voted: number;
  level: string;
  handChecked: boolean;
  handCheckedAt: string | null;
  checkedNotClash: boolean;
  checkNote: string | null;
  greyNote: string | null;
  escalated: boolean;
  fixText: string | null;
  fixSide: string | null;
  /** When the card was first raised. */
  firstSeen?: string;
  a: ClashSide;
  b: ClashSide;
  attribute: string;
  subject: string;
  votes: { model: string; sameFact: boolean; sameScope: boolean; conflict: boolean; reason: string | null }[];
}

/** A card with two open reports from different callers is left out until a person re-checks it, unless `includeHidden` is set. */
export async function listClashes(db: Db, siteId: number, page: { offset: number; limit: number; id?: number; includeHidden?: boolean } = { offset: 0, limit: 1_000_000 }): Promise<ClashView[]> {
  const only = page.id ?? null;
  const showHidden = page.includeHidden ?? false;
  const rows = await db.sql<{
    id: number; pair_id: number; a_id: number; b_id: number; verdict: "red" | "grey"; strength: string | null; agreeing: number | null; voted: number | null; level: string | null;
    hand_checked: boolean; hand_checked_at: Date | string | null; checked_not_clash: boolean; check_note: string | null; grey_note: string | null; escalated: boolean;
    fix_text: string | null; fix_side: string | null; subject: string; attribute: string; first_seen: Date | string;
    a_url: string; a_title: string | null; a_quote: string; a_header: string | null; a_scope: string | null; a_value: string | null; a_unit: string | null; a_vn: number | null; a_un: string | null; a_pos: number | null; a_occ: number | null;
    b_url: string; b_title: string | null; b_quote: string; b_header: string | null; b_scope: string | null; b_value: string | null; b_unit: string | null; b_vn: number | null; b_un: string | null; b_pos: number | null; b_occ: number | null;
  }>`
    SELECT c.id, c.pair_id, fa.id AS a_id, fb.id AS b_id, c.verdict, c.strength, c.agreeing, c.voted, pr.match_level AS level, c.hand_checked, c.hand_checked_at, c.checked_not_clash,
           c.check_note, c.grey_note, c.escalated, c.fix_text, c.fix_side, fa.subject, fa.attribute, c.first_seen,
           pa.url AS a_url, pa.title AS a_title, fa.quote AS a_quote, sa.table_header AS a_header, fa.scope AS a_scope, fa.value_text AS a_value, fa.unit AS a_unit, fa.value_norm AS a_vn, fa.unit_norm AS a_un,
           CASE WHEN fa.pos_version = ${POSITION_VERSION}::int THEN fa.value_pos END AS a_pos, CASE WHEN fa.pos_version = ${POSITION_VERSION}::int THEN fa.value_occ END AS a_occ,
           pb.url AS b_url, pb.title AS b_title, fb.quote AS b_quote, sb.table_header AS b_header, fb.scope AS b_scope, fb.value_text AS b_value, fb.unit AS b_unit, fb.value_norm AS b_vn, fb.unit_norm AS b_un,
           CASE WHEN fb.pos_version = ${POSITION_VERSION}::int THEN fb.value_pos END AS b_pos, CASE WHEN fb.pos_version = ${POSITION_VERSION}::int THEN fb.value_occ END AS b_occ
    FROM clashes c JOIN pairs pr ON pr.id = c.pair_id
    JOIN facts fa ON fa.id = pr.fact_a JOIN pages pa ON pa.id = fa.page_id
    JOIN facts fb ON fb.id = pr.fact_b JOIN pages pb ON pb.id = fb.page_id
    LEFT JOIN snippets sa ON sa.page_id = fa.page_id AND sa.hash = fa.snippet_hash AND sa.page_sha = fa.page_sha
    LEFT JOIN snippets sb ON sb.page_id = fb.page_id AND sb.hash = fb.snippet_hash AND sb.page_sha = fb.page_sha
    WHERE pr.site_id = ${siteId} AND c.import_batch IS NULL AND pr.import_batch IS NULL AND fa.import_batch IS NULL AND fb.import_batch IS NULL AND pa.import_batch IS NULL AND pb.import_batch IS NULL
      AND (${only}::int IS NULL OR c.id = ${only}::int)
      AND (${showHidden}::boolean OR c.hand_checked OR c.checked_not_clash OR (SELECT count(*) FROM flags fl WHERE fl.clash_id = c.id AND fl.cleared_at IS NULL AND fl.bucket IS NOT NULL) < ${FLAGS_TO_HIDE}::int)
    ORDER BY (c.verdict = 'red') DESC, c.agreeing DESC NULLS LAST, c.id OFFSET ${page.offset} LIMIT ${page.limit}`;
  const pairIds = JSON.stringify(rows.map((r) => r.pair_id));
  const votes = await db.sql<{ pair_id: number; model: string; same_fact: boolean; same_scope: boolean; conflict: boolean; reason: string | null }>`
    SELECT v.pair_id, v.model, v.same_fact, v.same_scope, v.conflict, v.reason FROM votes v
    WHERE v.pair_id IN (SELECT jsonb_array_elements_text(${pairIds}::jsonb)::int) ORDER BY v.id`;
  const byPair = new Map<number, ClashView["votes"]>();
  for (const v of votes) {
    const list = byPair.get(v.pair_id) ?? [];
    list.push({ model: v.model, sameFact: v.same_fact, sameScope: v.same_scope, conflict: v.conflict, reason: v.reason });
    byPair.set(v.pair_id, list);
  }
  return rows.map((r) => ({
    id: r.id, pairId: r.pair_id, verdict: r.verdict, strength: r.strength, agreeing: r.agreeing ?? 0, voted: r.voted ?? 0, level: r.level ?? "strict",
    handChecked: r.hand_checked, handCheckedAt: r.hand_checked_at ? new Date(r.hand_checked_at).toISOString() : null, checkedNotClash: r.checked_not_clash,
    checkNote: r.check_note, greyNote: r.grey_note, escalated: r.escalated,
    fixText: r.fix_text, fixSide: r.fix_side, subject: r.subject, attribute: r.attribute, firstSeen: new Date(r.first_seen).toISOString(),
    a: { factId: r.a_id, url: r.a_url, title: r.a_title, quote: r.a_quote, tableHeader: r.a_header, scope: r.a_scope, value: r.a_value, unit: r.a_unit, valueNorm: r.a_vn, unitNorm: r.a_un, valuePos: r.a_pos, valueOcc: r.a_occ },
    b: { factId: r.b_id, url: r.b_url, title: r.b_title, quote: r.b_quote, tableHeader: r.b_header, scope: r.b_scope, value: r.b_value, unit: r.b_unit, valueNorm: r.b_vn, unitNorm: r.b_un, valuePos: r.b_pos, valueOcc: r.b_occ },
    votes: byPair.get(r.pair_id) ?? [],
  }));
}

/** Dollars and tokens the jury and the fix wording used for a site, from the stored votes and fixes. */
export async function juryUsage(db: Db, siteId: number): Promise<{ model: string; tokensIn: number; tokensOut: number }[]> {
  const v = await db.sql<{ model: string; tin: number; tout: number }>`
    SELECT v.model, coalesce(sum(v.tokens_in), 0)::int AS tin, coalesce(sum(v.tokens_out), 0)::int AS tout
    FROM votes v JOIN pairs pr ON pr.id = v.pair_id WHERE pr.site_id = ${siteId} AND pr.import_batch IS NULL GROUP BY v.model`;
  const [f] = await db.sql<{ tin: number; tout: number }>`
    SELECT coalesce(sum(c.fix_tokens_in), 0)::int AS tin, coalesce(sum(c.fix_tokens_out), 0)::int AS tout
    FROM clashes c JOIN pairs pr ON pr.id = c.pair_id WHERE pr.site_id = ${siteId} AND c.import_batch IS NULL AND pr.import_batch IS NULL`;
  const out = v.map((r) => ({ model: r.model, tokensIn: r.tin, tokensOut: r.tout }));
  if (f && (f.tin > 0 || f.tout > 0)) out.push({ model: "claude-haiku-5-5", tokensIn: f.tin, tokensOut: f.tout });
  return out;
}

export async function saveScan(db: Db, siteId: number, s: { pagesRead: number; pagesSkipped: number; facts: number; reds: number; greys: number; credits: number }, kind: "census" | "live" = "census"): Promise<void> {
  // one scan row per kind: a census edition is replaced by the next census, a live edition by the next live check
  await db.sql`DELETE FROM scans WHERE site_id = ${siteId} AND kind = ${kind} AND import_batch IS NULL`;
  await db.sql`
    INSERT INTO scans (site_id, kind, ended, pages_read, pages_skipped, facts, reds, greys, credits_used)
    VALUES (${siteId}, ${kind}, NOW(), ${s.pagesRead}, ${s.pagesSkipped}, ${s.facts}, ${s.reds}, ${s.greys}, ${s.credits})`;
}

export async function lastScan(db: Db, siteId: number): Promise<{ reds: number; greys: number; credits: number; ended: string | null; kind: string } | null> {
  const rows = await db.sql<{ reds: number; greys: number; credits_used: number; ended: Date | string | null; kind: string }>`
    SELECT reds, greys, credits_used, ended, kind FROM scans WHERE site_id = ${siteId} AND import_batch IS NULL ORDER BY id DESC LIMIT 1`;
  const r = rows[0];
  return r ? { reds: r.reds, greys: r.greys, credits: Number(r.credits_used), ended: r.ended ? new Date(r.ended).toISOString() : null, kind: r.kind } : null;
}

const wordsOf = (t: string) => new Set((t.toLowerCase().match(/[a-z]{3,}/g) ?? []));
const share = (fix: Set<string>, quote: string) => {
  if (fix.size === 0) return 0;
  const q = wordsOf(quote);
  let n = 0;
  for (const w of fix) if (q.has(w)) n++;
  return n / fix.size;
};

/**
 * A fix is a replacement sentence for one side's quote. For clashes whose pair was turned round without its side (an older
 * migration did that), finds the side the sentence rewords by the words it shares with each quote, and sets fix_side to it
 * when one quote is clearly closer than the stored side's. Returns how many it corrected. Safe to repeat.
 */
export async function repairFixSides(db: Db): Promise<number> {
  const rows = await db.sql<{ id: number; fix_text: string; fix_side: string; a_quote: string; b_quote: string }>`
    SELECT c.id, c.fix_text, c.fix_side, fa.quote AS a_quote, fb.quote AS b_quote
    FROM clashes c JOIN pairs pr ON pr.id = c.pair_id JOIN facts fa ON fa.id = pr.fact_a JOIN facts fb ON fb.id = pr.fact_b
    WHERE c.fix_text IS NOT NULL AND c.fix_side IS NOT NULL`;
  const wrong: { id: number; side: string }[] = [];
  for (const r of rows) {
    const fix = wordsOf(r.fix_text);
    const sa = share(fix, r.a_quote);
    const sb = share(fix, r.b_quote);
    const closer = sa - sb >= 0.15 ? "a" : sb - sa >= 0.15 ? "b" : null;
    if (closer && closer !== r.fix_side) wrong.push({ id: r.id, side: closer });
  }
  if (wrong.length > 0) await db.sql`UPDATE clashes c SET fix_side = v.side FROM jsonb_to_recordset(${JSON.stringify(wrong)}::jsonb) v(id int, side text) WHERE c.id = v.id`;
  return wrong.length;
}

/** Where the next pairing run of a site starts, left by a run that stopped early. */
export async function getPairCursor(db: Db, siteId: number): Promise<string | null> {
  const [r] = await db.sql<{ c: string | null }>`SELECT pair_cursor AS c FROM sites WHERE id = ${siteId}`;
  return r?.c ?? null;
}
export async function setPairCursor(db: Db, siteId: number, cursor: string | null): Promise<void> {
  await db.sql`UPDATE sites SET pair_cursor = ${cursor} WHERE id = ${siteId}`;
}

/** The pairs already stored for a site, as `pairIdentity` writes them, so a run that stopped early carries on adding new ones. */
export async function storedPairIdentities(db: Db, siteId: number): Promise<Set<string>> {
  const rows = await db.sql<{ k: string }>`SELECT fact_a || '-' || fact_b AS k FROM pairs WHERE site_id = ${siteId}`;
  return new Set(rows.map((r) => r.k));
}

export interface DeskScan {
  id: number;
  kind: string;
  started: string;
  ended: string | null;
  pagesRead: number;
  pagesSkipped: number;
  facts: number;
  reds: number;
  greys: number;
  credits: number;
}

export interface DeskPage {
  url: string;
  title: string | null;
  reasonCode: string;
  reason: string | null;
}

/** What the site desk shows besides the cards: the scans so far (newest first) and the pages that could not be read, with the reason. */
export async function siteDesk(db: Db, siteId: number, limits: { scans?: number; pages?: number } = {}): Promise<{ scans: DeskScan[]; notRead: DeskPage[] }> {
  const scans = await db.sql<{ id: number; kind: string; started: Date | string; ended: Date | string | null; pages_read: number; pages_skipped: number; facts: number; reds: number; greys: number; credits_used: number }>`
    SELECT s.id, s.kind, s.started, s.ended, s.pages_read, s.pages_skipped, s.facts, s.reds, s.greys, s.credits_used
    FROM scans s WHERE s.site_id = ${siteId} AND s.import_batch IS NULL ORDER BY s.id DESC LIMIT ${limits.scans ?? 20}`;
  const pages = await db.sql<{ url: string; title: string | null; reason_code: string | null; reason: string | null }>`
    SELECT p.url, p.title, p.reason_code, p.reason FROM pages p
    WHERE p.site_id = ${siteId} AND p.import_batch IS NULL AND p.status = 'not_read' ORDER BY p.reason_code NULLS LAST, p.url LIMIT ${limits.pages ?? 200}`;
  const iso = (d: Date | string) => new Date(d).toISOString();
  return {
    scans: scans.map((s) => ({ id: s.id, kind: s.kind, started: iso(s.started), ended: s.ended ? iso(s.ended) : null, pagesRead: s.pages_read, pagesSkipped: s.pages_skipped, facts: s.facts, reds: s.reds, greys: s.greys, credits: Number(s.credits_used) })),
    notRead: pages.map((p) => ({ url: p.url, title: p.title, reasonCode: p.reason_code ?? "unknown", reason: p.reason })),
  };
}
