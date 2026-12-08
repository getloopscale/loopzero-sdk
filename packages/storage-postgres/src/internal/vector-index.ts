import { createHash } from "node:crypto";

import { advisoryLockKey } from "./lock-key.js";
import { rollbackOrAttach } from "./migrations.js";
import type { PostgresQueryable } from "./pool.js";

// The approximate-nearest-neighbour index of the memory vectors (OC-131).
//
// `memory_embeddings.embedding` is a dimensionless `vector`, so one table serves every model, and an
// HNSW index needs a fixed dimension. pgvector's answer for mixed dimensions is an expression index
// over a cast, partial on the rows it may hold: one index per (model, dimension), built when a store
// with that embedder opens. A query uses it only when it repeats the same cast and the same
// predicate, which `hybridRecallSql` does with the {@link AnnIndexPlan} it is given.

/** pgvector's limit for an HNSW index over `vector`; above it the index stores `halfvec`. */
export const HNSW_VECTOR_MAX_DIMENSIONS = 2000;
/** pgvector's limit for an HNSW index over `halfvec`; above it the search stays exact. */
export const HNSW_HALFVEC_MAX_DIMENSIONS = 4000;

/** How the vectors of one model are searched. */
export interface AnnIndexPlan {
  /** The element type the index stores and the query casts to. */
  readonly elementType: "vector" | "halfvec";
  readonly dimension: number;
  /** The index's unquoted name inside the store's schema. */
  readonly indexName: string;
}

/**
 * The HNSW index for `model` at `dimension`, or `undefined` when pgvector cannot index that many
 * dimensions and the search stays an exact scan. The name is derived from the pair, so every
 * process building it agrees on it.
 */
export function annIndexPlan(model: string, dimension: number): AnnIndexPlan | undefined {
  const digest = createHash("sha256")
    .update(`${model}\u0000${dimension}`)
    .digest("hex")
    .slice(0, 16);
  return hnswPlan(dimension, `memory_embeddings_hnsw_${digest}`);
}

/**
 * The HNSW plan for vectors of `dimension` under `indexName`, or `undefined` when pgvector cannot
 * index that many dimensions.
 */
export function hnswPlan(dimension: number, indexName: string): AnnIndexPlan | undefined {
  if (!Number.isInteger(dimension) || dimension < 1) return undefined;
  if (dimension > HNSW_HALFVEC_MAX_DIMENSIONS) return undefined;
  return {
    elementType: dimension <= HNSW_VECTOR_MAX_DIMENSIONS ? "vector" : "halfvec",
    dimension,
    indexName,
  };
}

/** `value` as an SQL string literal (DDL takes no parameters). */
function sqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/** The expression the index is built over and the query orders by, for alias `e`. */
export function annExpression(plan: AnnIndexPlan, alias = ""): string {
  const column = alias === "" ? "embedding" : `${alias}.embedding`;
  return `(${column}::${plan.elementType}(${String(plan.dimension)}))`;
}

/**
 * Build the HNSW index of `plan` for `model` if it is missing, and record it in
 * `memory_vector_indexes`. Under an advisory lock, so two processes opening the same schema build it
 * once. Runs in one transaction; a plain `CREATE INDEX` blocks writes to the table while it builds,
 * which on an empty or small table is immediate and on a large one is the one-off cost of turning
 * the index on.
 */
export async function ensureAnnIndex(
  client: PostgresQueryable,
  schemaName: string,
  quotedSchema: string,
  model: string,
  plan: AnnIndexPlan,
): Promise<void> {
  await buildHnswIndex(client, schemaName, {
    lockScope: "migrate:memory_vectors:hnsw",
    table: `${quotedSchema}.memory_embeddings`,
    plan,
    distance: "cosine",
    predicate: `model = ${sqlLiteral(model)} AND dimension = ${String(plan.dimension)}`,
    afterCreate: (tx) =>
      tx.query(
        `INSERT INTO ${quotedSchema}.memory_vector_indexes (model, dimension, index_name, element_type) ` +
          "VALUES ($1, $2, $3, $4) ON CONFLICT (model, dimension) DO NOTHING",
        [model, plan.dimension, plan.indexName, plan.elementType],
      ),
  });
}

/** One partial HNSW index over the `embedding` column of a table. */
export interface HnswIndexSpec {
  /** The advisory-lock scope, so two processes building the same index build it once. */
  readonly lockScope: `migrate:${string}`;
  /** The schema-qualified, quoted table. */
  readonly table: string;
  readonly plan: AnnIndexPlan;
  /** Cosine for the facts of `PostgresMemory`; L2 for the memory index, as sqlite-vec measures. */
  readonly distance: "cosine" | "l2";
  /** The rows the index holds, written into the DDL (it takes no parameters). */
  readonly predicate: string;
  /** Runs in the same transaction after the index exists. */
  readonly afterCreate?: (client: PostgresQueryable) => Promise<unknown>;
}

/**
 * Build the HNSW index of `spec` if it is missing, under an advisory lock and in one transaction. A
 * plain `CREATE INDEX` blocks writes to the table while it builds, which on an empty or small table
 * is immediate and on a large one is the one-off cost of turning the index on.
 */
export async function buildHnswIndex(
  client: PostgresQueryable,
  schemaName: string,
  spec: HnswIndexSpec,
): Promise<void> {
  const { plan } = spec;
  const opclass = `${plan.elementType}_${spec.distance === "cosine" ? "cosine" : "l2"}_ops`;
  await client.query("BEGIN");
  try {
    await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [
      advisoryLockKey(schemaName, spec.lockScope, plan.indexName),
    ]);
    await client.query(
      `CREATE INDEX IF NOT EXISTS "${plan.indexName}" ON ${spec.table} ` +
        `USING hnsw (${annExpression(plan)} ${opclass}) WHERE ${spec.predicate}`,
    );
    await spec.afterCreate?.(client);
    await client.query("COMMIT");
  } catch (err) {
    await rollbackOrAttach(client, err);
    throw err;
  }
}

/**
 * Whether the installed pgvector has iterative index scans (0.8.0 and later). Without them an HNSW
 * scan returns at most `hnsw.ef_search` candidates before the scope filter, so a recall narrowed to
 * one user among many could come back short; with them the scan keeps going until the limit is met.
 */
export async function hasIterativeScan(client: PostgresQueryable): Promise<boolean> {
  const { rows } = await client.query(
    "SELECT extversion FROM pg_extension WHERE extname = 'vector'",
  );
  const version = (rows[0] as { extversion?: string } | undefined)?.extversion ?? "0";
  const [major = 0, minor = 0] = version.split(".").map((part) => Number.parseInt(part, 10));
  return major > 0 || minor >= 8;
}
