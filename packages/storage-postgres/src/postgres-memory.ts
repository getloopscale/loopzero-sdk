import { randomUUID } from "node:crypto";

import {
  extractRawId,
  type MemoryAdapter,
  type MemoryAdapterCapabilities,
  MemoryAdapterError,
  type MemoryContext,
  type MemoryFact,
  type MemoryId,
  type MemoryTurnMessage,
  mkMemoryId,
  Plugin,
} from "loopzero-sdk";

import { isConnectionFailure, PostgresStorageError } from "./errors.js";
import { MEMORY_TRACK, MEMORY_VECTOR_TRACK } from "./internal/family-tracks.js";
import {
  FACT_COLUMNS,
  type FactRow,
  hybridRecallSql,
  insertFactSql,
  listFactsSql,
  type RecallRow,
  scopeParams,
  textRecallSql,
  upsertEmbeddingSql,
  vectorLiteral,
} from "./internal/memory-queries.js";
import { applyMigrations } from "./internal/migrations.js";
import type { PostgresPoolClient } from "./internal/pool.js";
import { type PostgresConnectionOptions, PostgresStoreBase } from "./internal/store-base.js";
import { ensureVectorExtension } from "./internal/vector-extension.js";
import {
  type AnnIndexPlan,
  annIndexPlan,
  ensureAnnIndex,
  hasIterativeScan,
} from "./internal/vector-index.js";

/** The adapter id: the prefix of every {@link MemoryId} this adapter mints. */
export const POSTGRES_MEMORY_ADAPTER_ID = "postgres";

/**
 * What turns text into vectors. `EmbeddingRuntime` from `loopzero-sdk-memory` satisfies it, and so
 * does any object with these three members.
 *
 * @public
 */
export interface PostgresMemoryEmbedder {
  /** The model id, stored with each vector so a search only compares vectors of one model. */
  readonly model: string;
  /** The length of every vector `embed` returns. */
  readonly dimension: number;
  /** One vector per text, in order. */
  embed(texts: ReadonlyArray<string>): Promise<number[][]>;
}

/**
 * Options for {@link PostgresMemory}: where to connect, plus the search settings.
 *
 * @public
 */
export interface PostgresMemoryOptions extends PostgresConnectionOptions {
  /**
   * Turns on vector and hybrid search; needs the pgvector extension (created on first use when this
   * role may). Without it the store does keyword search only and never touches pgvector.
   */
  readonly embedder?: PostgresMemoryEmbedder;
  /** Hybrid weight of the vector score, 0..1. Default 0.6, as the SDK's memory index. */
  readonly vectorWeight?: number;
  /** Hybrid weight of the keyword score, 0..1. Default 0.4. */
  readonly textWeight?: number;
  /**
   * How vectors are searched. `"hnsw"` (the default) builds a pgvector HNSW index for the
   * embedder's model and dimension when the store opens, over `vector` up to 2,000 dimensions and
   * over `halfvec` up to 4,000; above that the search stays exact. `"exact"` scans every vector of
   * the scope, which returns the true nearest facts at a cost that grows with the store.
   */
  readonly vectorIndex?: "hnsw" | "exact";
  /**
   * The HNSW candidate list per search (`hnsw.ef_search`), 1..1000. Default 100: higher finds more
   * of the true nearest facts and costs more time. Ignored with `vectorIndex: "exact"`.
   */
  readonly efSearch?: number;
}

/**
 * One fact to import with {@link PostgresMemory.importFacts}, keyed by an id from its source.
 *
 * @public
 */
export interface ImportedMemoryFact {
  /** Stable in the source; the fact is stored under it, so importing it twice keeps one copy. */
  readonly sourceId: string;
  readonly text: string;
  /** When the source last changed it, ISO 8601. Becomes the fact's `createdAt`. */
  readonly modified?: string;
}

/**
 * How many facts and vectors the store holds for the whole schema.
 *
 * @public
 */
export interface PostgresMemoryStatus {
  readonly facts: number;
  /** One entry per embedding model in the store. */
  readonly embeddings: ReadonlyArray<{ model: string; dimension: number; count: number }>;
  /** Whether this instance has an embedder, so recall is hybrid rather than keyword-only. */
  readonly vectorSearch: boolean;
  /**
   * How this instance searches vectors: through an HNSW index, by an exact scan (asked for, or
   * a dimension pgvector cannot index), or not at all (no embedder). Read once the store opened.
   */
  readonly vectorIndex: "hnsw" | "exact" | "none";
}

const CAPABILITIES: MemoryAdapterCapabilities = {
  history: false,
  sessions: true,
  tenancy: true,
  reasoning: false,
  toolSchemas: false,
  prefetch: false,
};

const CANDIDATES_PER_KIND = 50;
const DEFAULT_EF_SEARCH = 100;
const DEFAULT_RECALL = 10;
const LIST_PAGE = 100;

function invalid(message: string): MemoryAdapterError {
  return new MemoryAdapterError(message, {
    adapterId: POSTGRES_MEMORY_ADAPTER_ID,
    code: "invalid_input",
  });
}

/** A failure of the database or the embedder, as the `MemoryAdapter` contract types it. */
function asAdapterError(err: unknown, what: string): MemoryAdapterError {
  if (err instanceof MemoryAdapterError) return err;
  const cause = err instanceof PostgresStorageError ? err.cause : err;
  const detail = err instanceof Error ? err.message : String(err);
  return new MemoryAdapterError(`postgres memory ${what} failed: ${detail}`, {
    adapterId: POSTGRES_MEMORY_ADAPTER_ID,
    code: isConnectionFailure(cause) ? "network" : "unknown",
    cause: err,
  });
}

function textOf(content: string | MemoryTurnMessage[]): string {
  if (typeof content === "string") return content.trim();
  return content
    .filter((m) => m.content.trim() !== "")
    .map((m) => `${m.role}: ${m.content.trim()}`)
    .join("\n");
}

function factOf(row: FactRow | RecallRow, score?: number): MemoryFact {
  return {
    id: mkMemoryId(POSTGRES_MEMORY_ADAPTER_ID, row.fact_id),
    content: row.content,
    createdAt: row.created_at.toISOString(),
    ...(row.metadata !== null
      ? { metadata: JSON.parse(row.metadata) as Record<string, unknown> }
      : {}),
    ...(score !== undefined ? { score } : {}),
  };
}

/**
 * A `MemoryAdapter` over PostgreSQL: facts with full-text search, and vector or hybrid search through
 * pgvector when given an {@link PostgresMemoryEmbedder}. Register it with {@link postgresMemory}.
 *
 * Recall ranks keyword matches by `ts_rank_cd` (normalised to `rank / (rank + 1)`) and, with an
 * embedder, by cosine similarity to the query among vectors of the same model; a fact found either
 * way is scored `vectorWeight * vector + textWeight * keyword`. The vector search goes through a
 * pgvector HNSW index for the embedder's model (see {@link PostgresMemoryOptions.vectorIndex}).
 *
 * Failures are `MemoryAdapterError` with `adapterId: "postgres"`: `invalid_input` for empty content
 * or an id minted by another adapter, `not_found` for a delete of a missing id, `network` when the
 * server cannot be reached, and `unknown` otherwise, the original error as `cause`.
 *
 * @public
 */
export class PostgresMemory extends PostgresStoreBase implements MemoryAdapter {
  readonly id = POSTGRES_MEMORY_ADAPTER_ID;
  readonly capabilities = CAPABILITIES;
  private readonly embedder: PostgresMemoryEmbedder | undefined;
  private readonly vectorWeight: number;
  private readonly textWeight: number;
  private readonly wantsAnnIndex: boolean;
  private readonly efSearch: number;
  /** The HNSW index recall uses, set once the store opened; undefined means an exact scan. */
  private annPlan: AnnIndexPlan | undefined;
  /** Whether pgvector can keep scanning the index past `ef_search` until the scope fills the limit. */
  private iterativeScan = false;

  constructor(options: PostgresMemoryOptions) {
    super("PostgresMemory", options, [MEMORY_TRACK]);
    this.embedder = options.embedder;
    const vectorWeight = options.vectorWeight ?? 0.6;
    const textWeight = options.textWeight ?? 0.4;
    if (!(vectorWeight >= 0 && textWeight >= 0 && vectorWeight + textWeight > 0)) {
      throw invalid("PostgresMemory weights must be non-negative and not both zero");
    }
    this.vectorWeight = vectorWeight / (vectorWeight + textWeight);
    this.textWeight = textWeight / (vectorWeight + textWeight);
    const vectorIndex = options.vectorIndex ?? "hnsw";
    if (vectorIndex !== "hnsw" && vectorIndex !== "exact") {
      throw invalid(
        `PostgresMemory vectorIndex must be "hnsw" or "exact", got ${String(vectorIndex)}`,
      );
    }
    this.wantsAnnIndex = vectorIndex === "hnsw";
    const efSearch = options.efSearch ?? DEFAULT_EF_SEARCH;
    if (!Number.isInteger(efSearch) || efSearch < 1 || efSearch > 1000) {
      throw invalid(
        `PostgresMemory efSearch must be an integer from 1 to 1000, got ${String(efSearch)}`,
      );
    }
    this.efSearch = efSearch;
  }

  protected override async migrate(client: PostgresPoolClient): Promise<void> {
    await super.migrate(client);
    if (this.embedder === undefined) return;
    await ensureVectorExtension(client, this.schemaName);
    await applyMigrations(client, this.schemaName, this.quotedSchema, MEMORY_VECTOR_TRACK);
    const plan = this.wantsAnnIndex
      ? annIndexPlan(this.embedder.model, this.embedder.dimension)
      : undefined;
    if (plan !== undefined) {
      await ensureAnnIndex(client, this.schemaName, this.quotedSchema, this.embedder.model, plan);
      this.iterativeScan = await hasIterativeScan(client);
    }
    this.annPlan = plan;
  }

  /** Always true: the options were checked when the adapter was built. */
  isAvailable(): boolean {
    return true;
  }

  /** Create the schema and tables now instead of on the first call. */
  async initialize(): Promise<void> {
    await this.ready().catch((err: unknown) => {
      throw asAdapterError(err, "initialize");
    });
  }

  async write(content: string | MemoryTurnMessage[], ctx: MemoryContext): Promise<MemoryId> {
    const text = textOf(content);
    if (text === "") throw invalid("postgres memory refuses an empty fact");
    if (ctx.userId.trim() === "") throw invalid("postgres memory needs a non-empty ctx.userId");
    const factId = randomUUID();
    await this.insertFacts([{ factId, text }], ctx, "write");
    return mkMemoryId(this.id, factId);
  }

  /**
   * Store `facts` under ids derived from their `sourceId`, embedding them when this instance has an
   * embedder. A fact imported before is skipped, so an interrupted import can simply be run again.
   */
  async importFacts(
    facts: readonly ImportedMemoryFact[],
    ctx: MemoryContext,
  ): Promise<{ imported: number; skipped: number }> {
    const rows = facts
      .map((f) => ({ factId: `import:${f.sourceId}`, text: f.text.trim(), createdAt: f.modified }))
      .filter((f) => f.text !== "");
    const imported = await this.insertFacts(rows, ctx, "import");
    return { imported, skipped: facts.length - imported };
  }

  private async insertFacts(
    facts: ReadonlyArray<{ factId: string; text: string; createdAt?: string | undefined }>,
    ctx: MemoryContext,
    what: string,
  ): Promise<number> {
    if (facts.length === 0) return 0;
    const vectors = await this.embed(
      facts.map((f) => f.text),
      what,
    );
    const metadata = ctx.metadata === undefined ? null : JSON.stringify(ctx.metadata);
    return this.transaction("writeMemory", async (client) => {
      let inserted = 0;
      for (const [i, fact] of facts.entries()) {
        if (await this.insertOne(client, fact, ctx, metadata, vectors?.[i])) inserted++;
      }
      return inserted;
    }).catch((err: unknown) => {
      throw asAdapterError(err, what);
    });
  }

  /** Insert one fact and its vector. False when a fact with that id was already stored. */
  private async insertOne(
    client: PostgresPoolClient,
    fact: { factId: string; text: string; createdAt?: string | undefined },
    ctx: MemoryContext,
    metadata: string | null,
    vector: number[] | undefined,
  ): Promise<boolean> {
    const { rows } = await client.query(insertFactSql(this.quotedSchema), [
      fact.factId,
      ctx.userId,
      ctx.tenantId ?? null,
      ctx.agentId ?? null,
      ctx.sessionId ?? null,
      ctx.tags ?? [],
      metadata,
      fact.text,
      fact.createdAt ?? null,
    ]);
    if (rows.length === 0) return false;
    if (vector !== undefined && this.embedder !== undefined) {
      await client.query(upsertEmbeddingSql(this.quotedSchema), [
        fact.factId,
        this.embedder.model,
        this.embedder.dimension,
        vectorLiteral(vector),
      ]);
    }
    return true;
  }

  /** Embed `texts`, refusing vectors of the wrong length or with non-finite values. */
  private async embed(texts: readonly string[], what: string): Promise<number[][] | undefined> {
    const embedder = this.embedder;
    if (embedder === undefined) return undefined;
    const vectors = await embedder.embed(texts).catch((err: unknown) => {
      throw asAdapterError(err, `${what} (embedding with ${embedder.model})`);
    });
    const bad = vectors.findIndex(
      (v) => v.length !== embedder.dimension || !v.every((x) => Number.isFinite(x)),
    );
    if (vectors.length !== texts.length || bad !== -1) {
      throw asAdapterError(
        new Error(
          `embedder ${embedder.model} returned ${vectors.length} vectors for ${texts.length} texts, ` +
            `or a vector that is not ${embedder.dimension} finite numbers`,
        ),
        what,
      );
    }
    return vectors;
  }

  async recall(query: string, ctx: MemoryContext, k = DEFAULT_RECALL): Promise<MemoryFact[]> {
    if (k <= 0 || query.trim() === "") return [];
    const base = [...scopeParams(ctx), query, CANDIDATES_PER_KIND];
    const vector = (await this.embed([query], "recall"))?.[0];
    const rows = await (vector === undefined || this.embedder === undefined
      ? this.query<RecallRow>("recallMemory", textRecallSql(this.quotedSchema), base)
      : this.hybridRecall(
          [...base, vectorLiteral(vector), this.embedder.model],
          this.embedder.dimension,
        )
    ).catch((err: unknown) => {
      throw asAdapterError(err, "recall");
    });
    const hybrid = vector !== undefined;
    return rows
      .map((row) => {
        const text = row.text_rank / (row.text_rank + 1);
        const similarity = Math.max(0, row.similarity ?? 0);
        const score = hybrid ? this.vectorWeight * similarity + this.textWeight * text : text;
        return { row, score };
      })
      .sort((a, b) => b.score - a.score || b.row.created_at.getTime() - a.row.created_at.getTime())
      .slice(0, k)
      .map(({ row, score }) => factOf(row, score));
  }

  /**
   * The hybrid query. Through the HNSW index it runs in its own transaction, so the search settings
   * (`SET LOCAL`) apply to this query alone and never leak into a pooled connection.
   */
  private async hybridRecall(params: unknown[], dimension: number): Promise<RecallRow[]> {
    await this.ready();
    const plan = this.annPlan;
    if (plan === undefined) {
      return this.query<RecallRow>("recallMemory", hybridRecallSql(this.quotedSchema), [
        ...params,
        dimension,
      ]);
    }
    return this.transaction("recallMemory", async (client) => {
      await client.query(`SET LOCAL hnsw.ef_search = ${String(this.efSearch)}`);
      if (this.iterativeScan) await client.query("SET LOCAL hnsw.iterative_scan = relaxed_order");
      const { rows } = await client.query(hybridRecallSql(this.quotedSchema, plan), params);
      return rows as RecallRow[];
    });
  }

  async delete(id: MemoryId): Promise<void> {
    const raw = extractRawId(id, this.id);
    const rows = await this.query<{ fact_id: string }>(
      "deleteMemory",
      `DELETE FROM ${this.quotedSchema}.memory_facts WHERE fact_id = $1 RETURNING fact_id`,
      [raw],
    ).catch((err: unknown) => {
      throw asAdapterError(err, "delete");
    });
    if (rows.length === 0) {
      throw new MemoryAdapterError(`postgres memory has no fact ${id}`, {
        adapterId: this.id,
        code: "not_found",
      });
    }
  }

  async get(id: MemoryId): Promise<MemoryFact | null> {
    const raw = extractRawId(id, this.id);
    const rows = await this.query<FactRow>(
      "readMemory",
      `SELECT ${FACT_COLUMNS} FROM ${this.quotedSchema}.memory_facts WHERE fact_id = $1`,
      [raw],
    ).catch((err: unknown) => {
      throw asAdapterError(err, "get");
    });
    const row = rows[0];
    return row === undefined ? null : factOf(row);
  }

  /**
   * The facts of `ctx`'s scope in write order. `cursor` is the opaque value of a previous fact's
   * position (`metadata` is not it): pass none to start at the beginning. `limit` caps the total.
   */
  async *list(
    ctx: MemoryContext,
    opts: { cursor?: string; limit?: number } = {},
  ): AsyncIterable<MemoryFact> {
    let after = opts.cursor ?? "0";
    let remaining = opts.limit ?? Number.POSITIVE_INFINITY;
    while (remaining > 0) {
      const page = await this.query<FactRow>("readMemory", listFactsSql(this.quotedSchema), [
        ...scopeParams(ctx),
        after,
        Math.min(LIST_PAGE, remaining),
      ]).catch((err: unknown) => {
        throw asAdapterError(err, "list");
      });
      for (const row of page) yield factOf(row);
      const last = page.at(-1);
      if (last === undefined || page.length < LIST_PAGE) return;
      after = last.seq;
      remaining -= page.length;
    }
  }

  /** Counts for the whole schema, for a status page or a health check. */
  async status(): Promise<PostgresMemoryStatus> {
    const [facts] = await this.query<{ count: string }>(
      "readMemory",
      `SELECT count(*) AS count FROM ${this.quotedSchema}.memory_facts`,
    );
    const embeddings =
      this.embedder === undefined
        ? []
        : await this.query<{ model: string; dimension: number; count: string }>(
            "readMemory",
            `SELECT model, dimension, count(*) AS count FROM ${this.quotedSchema}.memory_embeddings GROUP BY model, dimension ORDER BY model`,
          );
    return {
      facts: Number(facts?.count ?? 0),
      embeddings: embeddings.map((e) => ({ ...e, count: Number(e.count) })),
      vectorSearch: this.embedder !== undefined,
      vectorIndex:
        this.embedder === undefined ? "none" : this.annPlan === undefined ? "exact" : "hnsw",
    };
  }

  /** The `MemoryAdapter` shutdown hook: end the adapter's own pool. */
  async shutdown(): Promise<void> {
    await this.dispose();
  }
}

/**
 * Wire PostgreSQL as the agent's long-term memory.
 *
 * ```ts
 * const agent = await Agent.create({
 *   model: { id: "openai/gpt-4o-mini" },
 *   plugins: [postgresMemory({ connectionString: process.env.DATABASE_URL, embedder })],
 * });
 * ```
 *
 * @public
 */
export function postgresMemory(options: PostgresMemoryOptions): Plugin {
  return Plugin.create({
    name: "loopzero-storage-postgres/memory",
    version: "0.1.0",
    kind: "memory",
    createProvider: () => new PostgresMemory(options),
  });
}
