import type { MemoryContext } from "loopzero-sdk";

import { type AnnIndexPlan, annExpression } from "./vector-index.js";

// SQL of the memory family, kept apart from the adapter so the adapter reads as behaviour.
//
// Scope: a fact belongs to one user and, optionally, one tenant, agent and session. A recall sees the
// facts of its user and exactly its tenant (no tenant sees only facts written without one); an agent
// or session in the context narrows the recall to that agent or session, and leaving it out sees all
// of them. The fragment below is repeated inside each candidate query rather than factored into a
// CTE, because a CTE referenced several times is materialised and would hide the GIN index.

/**
 * The scope predicate over alias `f`, binding `$1`..`$4`.
 *
 * The tenant test is spelled as `=` or `IS NULL`, not `IS NOT DISTINCT FROM`, because the planner
 * has no selectivity estimate for the latter: it guessed one row for a scope that held 50,000, and
 * then scanned every fact of the scope instead of the HNSW index (measured on pgvector 0.8, OC-131).
 * With a custom plan the parameter is folded and the planner sees `tenant_id = 'x'` or
 * `tenant_id IS NULL`, which its column statistics answer.
 */
const SCOPE =
  "f.user_id = $1 AND (f.tenant_id = $2 OR ($2::text IS NULL AND f.tenant_id IS NULL)) " +
  "AND ($3::text IS NULL OR f.agent_id = $3) AND ($4::text IS NULL OR f.session_id = $4)";

/** The four scope parameters, in the order {@link SCOPE} binds them. */
export function scopeParams(
  ctx: MemoryContext,
): [string, string | null, string | null, string | null] {
  return [ctx.userId, ctx.tenantId ?? null, ctx.agentId ?? null, ctx.sessionId ?? null];
}

/** One candidate row of a recall, before scoring. */
export interface RecallRow {
  readonly fact_id: string;
  readonly content: string;
  readonly created_at: Date;
  readonly metadata: string | null;
  readonly text_rank: number;
  readonly similarity: number | null;
}

const RESULT =
  "SELECT f.fact_id, f.content, f.created_at, f.metadata, COALESCE(t.rank, 0)::float8 AS text_rank";

/**
 * Keyword recall: facts whose full-text projection matches `$5` (web-search syntax: words, quoted
 * phrases, `-word`), best `ts_rank_cd` first, at most `$6` candidates.
 */
export function textRecallSql(s: string): string {
  return (
    "WITH text_hits AS (SELECT f.fact_id, ts_rank_cd(f.search_text, q.query) AS rank " +
    `FROM ${s}.memory_facts f, websearch_to_tsquery('simple', $5) AS q(query) ` +
    `WHERE ${SCOPE} AND f.search_text @@ q.query ORDER BY rank DESC LIMIT $6) ` +
    `${RESULT}, NULL::float8 AS similarity FROM ${s}.memory_facts f JOIN text_hits t USING (fact_id)`
  );
}

/**
 * Hybrid recall: the keyword candidates above plus the `$6` nearest facts by cosine distance to the
 * query vector `$7`, among embeddings of model `$8`.
 *
 * Without `plan` the vector half is exact, a scan of the scope's embeddings of dimension `$9`. With
 * `plan` it orders by the same cast expression and predicate the model's HNSW index was built with
 * (the dimension written into the text, because a type modifier cannot be a parameter), so the
 * planner can answer it from the index; it then binds only `$1`..`$8`.
 */
export function hybridRecallSql(s: string, plan?: AnnIndexPlan): string {
  const distance =
    plan === undefined
      ? "e.embedding <=> $7::vector"
      : `${annExpression(plan, "e")} <=> $7::${plan.elementType}(${String(plan.dimension)})`;
  const dimension = plan === undefined ? "$9" : String(plan.dimension);
  return (
    "WITH text_hits AS (SELECT f.fact_id, ts_rank_cd(f.search_text, q.query) AS rank " +
    `FROM ${s}.memory_facts f, websearch_to_tsquery('simple', $5) AS q(query) ` +
    `WHERE ${SCOPE} AND f.search_text @@ q.query ORDER BY rank DESC LIMIT $6), ` +
    `vector_hits AS (SELECT e.fact_id, 1 - (${distance}) AS similarity ` +
    `FROM ${s}.memory_embeddings e JOIN ${s}.memory_facts f USING (fact_id) ` +
    `WHERE ${SCOPE} AND e.model = $8 AND e.dimension = ${dimension} ` +
    `ORDER BY ${distance} LIMIT $6) ` +
    `${RESULT}, v.similarity::float8 AS similarity FROM ${s}.memory_facts f ` +
    "LEFT JOIN text_hits t USING (fact_id) LEFT JOIN vector_hits v USING (fact_id) " +
    "WHERE t.fact_id IS NOT NULL OR v.fact_id IS NOT NULL"
  );
}

/** Insert one fact; a fact id that exists already is left as it is (idempotent import). */
export function insertFactSql(s: string): string {
  return (
    `INSERT INTO ${s}.memory_facts (fact_id, user_id, tenant_id, agent_id, session_id, tags, metadata, content, created_at) ` +
    "VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9::timestamptz, now())) " +
    "ON CONFLICT (fact_id) DO NOTHING RETURNING fact_id"
  );
}

/** Insert or replace a fact's embedding for one model. */
export function upsertEmbeddingSql(s: string): string {
  return (
    `INSERT INTO ${s}.memory_embeddings (fact_id, model, dimension, embedding) VALUES ($1, $2, $3, $4::vector) ` +
    "ON CONFLICT (fact_id, model) DO UPDATE SET dimension = EXCLUDED.dimension, embedding = EXCLUDED.embedding"
  );
}

/** The fact columns `get` and `list` read. */
export const FACT_COLUMNS = "seq, fact_id, content, created_at, metadata";

/** A fact as `get` and `list` read it. */
export interface FactRow {
  readonly seq: string;
  readonly fact_id: string;
  readonly content: string;
  readonly created_at: Date;
  readonly metadata: string | null;
}

/** One page of a scope's facts in write order, after seq `$5`, at most `$6`. */
export function listFactsSql(s: string): string {
  return (
    `SELECT ${FACT_COLUMNS} FROM ${s}.memory_facts f WHERE ${SCOPE} AND f.seq > $5 ` +
    "ORDER BY f.seq LIMIT $6"
  );
}

/** Format a vector as the pgvector text literal `[1,2,3]`. */
export function vectorLiteral(values: readonly number[]): string {
  return `[${values.join(",")}]`;
}
