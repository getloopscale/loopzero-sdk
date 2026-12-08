import { type AnnIndexPlan, annExpression } from "./vector-index.js";

// SQL of the memory-index family, kept apart from the store so the store reads as behaviour. Every
// statement is scoped to one memory root (`root_id`), so roots sharing a schema never see each
// other's chunks.

/** The chunk columns a search returns, over aliases `c` (chunk) and `f` (file). */
const CHUNK_COLUMNS = "c.chunk_id, f.rel_path, f.source, c.start_line, c.end_line, c.text";

/** A chunk as a search reads it. `chunk_id` is BIGSERIAL, which the driver returns as a string. */
export interface ChunkRow {
  readonly chunk_id: string;
  readonly rel_path: string;
  readonly source: string;
  readonly start_line: number;
  readonly end_line: number;
  readonly text: string;
}

export interface TextMatchRow extends ChunkRow {
  readonly relevance: number;
}

/**
 * BM25 over the root's chunks, as SQLite FTS5's `bm25()` computes it: k1 = 1.2, b = 0.75,
 * idf = ln((N - n + 0.5) / (n + 0.5)) floored at 1e-6, summed over the query's phrases.
 *
 * `$1` root, `$2` the match `tsquery`, `$3` each phrase's words joined by a space (a token never
 * holds one), `$4` whether its last word is a prefix, `$5` the `tsquery` of each phrase alone (for
 * its document frequency n), `$6` the limit. A phrase's frequency in a chunk is the number of
 * positions where its first word starts and every later word follows at the next position, read
 * from the chunk's `tsvector`; for a single word that is how often the tokenizer saw it.
 */
export function textSearchSql(s: string): string {
  const word = (lexeme: string, w: string, last: string) =>
    `(CASE WHEN t.prefix AND ${last} THEN starts_with(${lexeme}, ${w}) ELSE ${lexeme} = ${w} END)`;
  return (
    "WITH stats AS (SELECT count(*)::float8 AS n, COALESCE(avg(token_count), 0)::float8 AS avgdl " +
    `FROM ${s}.memory_index_chunks WHERE root_id = $1), ` +
    "terms AS (SELECT string_to_array(u.term, ' ') AS words, u.prefix, " +
    `(SELECT count(*) FROM ${s}.memory_index_chunks d WHERE d.root_id = $1 AND d.search_vector @@ u.query)::float8 AS df ` +
    "FROM unnest($3::text[], $4::boolean[], $5::tsquery[]) AS u(term, prefix, query)), " +
    `hits AS (SELECT h.chunk_id, h.token_count, h.search_vector FROM ${s}.memory_index_chunks h ` +
    "WHERE h.root_id = $1 AND h.search_vector @@ $2::tsquery), " +
    "scored AS (SELECT h.chunk_id, COALESCE(sum(" +
    "GREATEST(ln((st.n - t.df + 0.5) / (t.df + 0.5)), 1e-6) * (tf.tf * 2.2) / " +
    "(tf.tf + 1.2 * (0.25 + 0.75 * h.token_count / GREATEST(st.avgdl, 1e-9)))" +
    "), 0) AS relevance FROM hits h CROSS JOIN stats st CROSS JOIN terms t " +
    "CROSS JOIN LATERAL (SELECT count(*)::float8 AS tf FROM (" +
    "SELECT DISTINCT p.pos FROM unnest(h.search_vector) l0, unnest(l0.positions) AS p(pos) " +
    `WHERE ${word("l0.lexeme", "t.words[1]", "cardinality(t.words) = 1")}) starts ` +
    "WHERE NOT EXISTS (SELECT 1 FROM unnest(t.words) WITH ORDINALITY AS w(word, i) WHERE w.i > 1 " +
    "AND NOT EXISTS (SELECT 1 FROM unnest(h.search_vector) l " +
    `WHERE ${word("l.lexeme", "w.word", "w.i = cardinality(t.words)")} ` +
    "AND (starts.pos + w.i - 1) = ANY(l.positions)))) tf " +
    "GROUP BY h.chunk_id) " +
    `SELECT ${CHUNK_COLUMNS}, sc.relevance::float8 AS relevance FROM scored sc ` +
    `JOIN ${s}.memory_index_chunks c USING (chunk_id) JOIN ${s}.memory_index_files f USING (file_id) ` +
    "ORDER BY sc.relevance DESC, c.chunk_id LIMIT $6"
  );
}

/** Chunks of root `$1` whose text contains `$2`, ignoring case, at most `$3`, in write order. */
export function substringSearchSql(s: string): string {
  return (
    `SELECT ${CHUNK_COLUMNS} FROM ${s}.memory_index_chunks c JOIN ${s}.memory_index_files f USING (file_id) ` +
    "WHERE c.root_id = $1 AND strpos(lower(c.text), lower($2)) > 0 ORDER BY c.chunk_id LIMIT $3"
  );
}

/** Chunks of root `$1` with the ids in `$2`. */
export function chunksByIdSql(s: string): string {
  return (
    `SELECT ${CHUNK_COLUMNS} FROM ${s}.memory_index_chunks c JOIN ${s}.memory_index_files f USING (file_id) ` +
    "WHERE c.root_id = $1 AND c.chunk_id = ANY($2::bigint[]) ORDER BY c.chunk_id"
  );
}

/** Insert or refresh a file of root `$1`; returns its id. */
export function upsertFileSql(s: string): string {
  return (
    `INSERT INTO ${s}.memory_index_files (root_id, path, rel_path, mtime, hash, source) ` +
    "VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (root_id, path) DO UPDATE SET " +
    "rel_path = EXCLUDED.rel_path, mtime = EXCLUDED.mtime, hash = EXCLUDED.hash, source = EXCLUDED.source " +
    "RETURNING file_id"
  );
}

/** Insert the chunks of file `$1` in root `$2`, one array element per chunk. */
export function insertChunksSql(s: string): string {
  return (
    `INSERT INTO ${s}.memory_index_chunks (file_id, root_id, start_line, end_line, text, hash, token_count, search_vector) ` +
    "SELECT $1, $2, u.start_line, u.end_line, u.text, u.hash, u.token_count, u.search_vector::tsvector " +
    "FROM unnest($3::int[], $4::int[], $5::text[], $6::text[], $7::int[], $8::text[]) " +
    "WITH ORDINALITY AS u(start_line, end_line, text, hash, token_count, search_vector, ord) ORDER BY u.ord"
  );
}

/** Store or replace the vectors of chunks `$3` (texts `$4`) at dimension `$2`, in root `$1`. */
export function upsertEmbeddingsSql(s: string): string {
  return (
    `INSERT INTO ${s}.memory_index_embeddings (chunk_id, root_id, dimension, embedding) ` +
    "SELECT u.chunk_id, $1, $2, u.embedding::vector FROM unnest($3::bigint[], $4::text[]) AS u(chunk_id, embedding) " +
    "ON CONFLICT (chunk_id) DO UPDATE SET root_id = EXCLUDED.root_id, dimension = EXCLUDED.dimension, embedding = EXCLUDED.embedding"
  );
}

/**
 * The `$3` chunks of root `$1` nearest to `$2` by L2 distance, among vectors of `dimension`.
 *
 * The dimension is written into the text (an integer the store validated), because a type modifier
 * cannot be a parameter and because a partial index is only usable when the planner sees the
 * literal its predicate names. With `plan` the query orders by the same cast expression the
 * dimension's HNSW index was built with, so the planner can answer it from the index.
 */
export function nearestChunksSql(s: string, dimension: number, plan?: AnnIndexPlan): string {
  const distance =
    plan === undefined
      ? "e.embedding <-> $2::vector"
      : `${annExpression(plan, "e")} <-> $2::${plan.elementType}(${String(plan.dimension)})`;
  return (
    `SELECT e.chunk_id, (${distance})::float8 AS distance FROM ${s}.memory_index_embeddings e ` +
    `WHERE e.root_id = $1 AND e.dimension = ${String(dimension)} ` +
    `ORDER BY ${distance} LIMIT $3`
  );
}
