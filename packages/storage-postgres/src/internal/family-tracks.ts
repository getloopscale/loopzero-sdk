import type { MigrationTrack } from "./migrations.js";

// The migrations of every family after sessions. Each track is versioned on its own (see
// {@link MigrationTrack}), and a shipped migration is never edited: a change is a new version.

/** Memory facts with a stored full-text projection. Needs no extension. */
export const MEMORY_TRACK: MigrationTrack = {
  family: "memory",
  ledgerTable: "memory_schema_migrations",
  migrations: [
    {
      version: 1,
      name: "memory_facts",
      // `search_text` is generated from `content` with the `simple` configuration: no stemming and
      // no stop words, so a name or an identifier is found as written, in any language. `metadata`
      // is TEXT, not JSONB, for the same reason session records are: it comes back as given.
      statements: (s) => [
        `CREATE TABLE ${s}.memory_facts (seq BIGSERIAL PRIMARY KEY, fact_id TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL, agent_id TEXT, session_id TEXT, tenant_id TEXT, tags TEXT[] NOT NULL DEFAULT '{}', metadata TEXT, content TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), search_text tsvector GENERATED ALWAYS AS (to_tsvector('simple', content)) STORED)`,
        `CREATE INDEX memory_facts_search ON ${s}.memory_facts USING GIN (search_text)`,
        `CREATE INDEX memory_facts_scope ON ${s}.memory_facts (user_id, seq)`,
      ],
    },
  ],
};

/**
 * One embedding per fact and model, kept beside the facts so keyword-only deployments never need
 * pgvector. The column is a dimensionless `vector`: one table serves any model, and a search only
 * compares vectors of the model (and dimension) it embedded the query with.
 */
export const MEMORY_VECTOR_TRACK: MigrationTrack = {
  family: "memory_vectors",
  ledgerTable: "memory_vector_schema_migrations",
  migrations: [
    {
      version: 1,
      name: "memory_embeddings",
      statements: (s) => [
        `CREATE TABLE ${s}.memory_embeddings (fact_id TEXT NOT NULL REFERENCES ${s}.memory_facts (fact_id) ON DELETE CASCADE, model TEXT NOT NULL, dimension INTEGER NOT NULL, embedding vector NOT NULL, PRIMARY KEY (fact_id, model))`,
        `CREATE INDEX memory_embeddings_model ON ${s}.memory_embeddings (model, dimension)`,
      ],
    },
    {
      version: 2,
      name: "memory_vector_indexes",
      // OC-131: the HNSW indexes are built per (model, dimension) when a store with that embedder
      // opens (`internal/vector-index.ts`), because the column has no fixed dimension. This table
      // records which exist, so a status page and an operator can see what is indexed and how.
      statements: (s) => [
        `CREATE TABLE ${s}.memory_vector_indexes (model TEXT NOT NULL, dimension INTEGER NOT NULL, index_name TEXT NOT NULL UNIQUE, element_type TEXT NOT NULL CHECK (element_type IN ('vector', 'halfvec')), created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (model, dimension))`,
      ],
    },
  ],
};

/** One row per run, keyed by run id so a retried append keeps one record. */
export const USAGE_TRACK: MigrationTrack = {
  family: "usage",
  ledgerTable: "usage_schema_migrations",
  migrations: [
    {
      version: 1,
      name: "usage_records",
      // The token columns are there to aggregate in SQL; `record` keeps the whole record as
      // appended (per-request breakdown, cost detail) so a read gives back exactly what came in.
      statements: (s) => [
        `CREATE TABLE ${s}.usage_records (seq BIGSERIAL PRIMARY KEY, run_id TEXT NOT NULL UNIQUE, agent_id TEXT NOT NULL, model TEXT NOT NULL, status TEXT NOT NULL, recorded_at TIMESTAMPTZ NOT NULL, input_tokens BIGINT NOT NULL, output_tokens BIGINT NOT NULL, total_tokens BIGINT NOT NULL, cost_usd DOUBLE PRECISION, record TEXT NOT NULL)`,
        `CREATE INDEX usage_records_agent_time ON ${s}.usage_records (agent_id, recorded_at)`,
        `CREATE INDEX usage_records_time ON ${s}.usage_records (recorded_at)`,
      ],
    },
  ],
};

/** The task registry's handles, one row per task id. */
export const TASK_TRACK: MigrationTrack = {
  family: "tasks",
  ledgerTable: "task_schema_migrations",
  migrations: [
    {
      version: 1,
      name: "tasks",
      statements: (s) => [
        `CREATE TABLE ${s}.tasks (task_id TEXT PRIMARY KEY, kind TEXT NOT NULL, state TEXT NOT NULL, submitted_at BIGINT NOT NULL, terminal_at BIGINT, handle TEXT NOT NULL)`,
        `CREATE INDEX tasks_submitted ON ${s}.tasks (submitted_at DESC)`,
        `CREATE INDEX tasks_terminal ON ${s}.tasks (terminal_at) WHERE terminal_at IS NOT NULL`,
      ],
    },
  ],
};
