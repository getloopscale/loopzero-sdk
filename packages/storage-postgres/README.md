# loopzero-storage-postgres

PostgreSQL storage for [`loopzero-sdk`](../sdk). It keeps an agent's sessions, long-term memory,
usage records and background tasks in PostgreSQL instead of SQLite files and JSON on the local disk.

Use it when several hosts serve the same agents, or when that data has to outlive the machine that
wrote it. An agent resumed on another host, with nothing on its disk, reads its history, memory and
usage back from the database.

## Install

```bash
pnpm add loopzero-storage-postgres pg
```

PostgreSQL 16 or newer. Vector search also needs the pgvector extension (`vector`); everything else
runs on a plain server.

## Sessions

```ts
import { Agent } from "loopzero-sdk";
import { PostgresSessionStore } from "loopzero-storage-postgres";

const sessionStore = new PostgresSessionStore({
  connectionString: process.env.DATABASE_URL,
  schemaName: "my_app",
});

const agent = await Agent.create({
  apiKey: process.env.OPENROUTER_API_KEY,
  model: { id: "openrouter/google/gemini-2.5-flash-lite" },
  local: { sessionStore },
});
```

- Records are stored as text, so a session reads back byte for byte what the SQLite store would.
  Each append is one transaction, ordered by a sequence number.
- One process writes a session at a time. The lease is a PostgreSQL advisory lock held for the
  session; a second writer gets `SessionBusyError`, and the server releases the lock when the
  holder's connection drops. Use a pooler in session mode: transaction mode breaks the lease.
- A read that cannot reach the database fails with `PostgresStorageError` instead of returning an
  empty history.

## Memory

`PostgresMemory` is a `MemoryAdapter`. Register it with the `postgresMemory()` plugin and the
agent's `memory.write` and `memory.recall` go to PostgreSQL:

```ts
import { postgresMemory } from "loopzero-storage-postgres";

const agent = await Agent.create({
  model: { id: "openai/gpt-4o-mini" },
  plugins: [postgresMemory({ connectionString: process.env.DATABASE_URL, embedder })],
});
```

- Without `embedder`, recall is full-text search (`simple` configuration, so names and identifiers
  match as written) and pgvector is never touched.
- With `embedder` (any `{ model, dimension, embed(texts) }`, such as an `EmbeddingRuntime` from
  `loopzero-sdk-memory`), each fact is embedded on write and recall is hybrid: keyword matches and
  the nearest vectors by cosine distance, scored `0.6 * vector + 0.4 * keyword` by default
  (`vectorWeight`, `textWeight`). Vectors are compared only with vectors of the same model. The
  vector search is exact, a scan of the user's embeddings, so it suits a personal or team store
  rather than millions of facts per user.
- The store creates the `vector` extension on first use when the role may. When it may not, the
  call fails with `PostgresExtensionUnavailableError`; run `CREATE EXTENSION vector;` once as a
  privileged role.
- A fact belongs to `ctx.userId` and, when given, a tenant, agent and session. Recall sees the
  user's facts in exactly the context's tenant; an agent or session in the context narrows it.
- Failures are `MemoryAdapterError` with `adapterId: "postgres"` (`invalid_input`, `not_found`,
  `network`, `unknown`), the database error as `cause`.

## Usage records

`PostgresUsageStore` implements the SDK's `local.usageStore`. The agent appends one record per run
that reported usage:

```ts
const usageStore = new PostgresUsageStore({ connectionString: process.env.DATABASE_URL });
const agent = await Agent.create({ model, local: { sessionStore, usageStore } });

await usageStore.summarize({ agentId: agent.agentId, from: startOfMonth });
// { runs, inputTokens, outputTokens, totalTokens, costUsd, unpricedRuns }
```

An append is idempotent per run id. `list(query)` returns records exactly as appended. The agent
never disposes this store; call `dispose()` when the process is done with it.

## Tasks

`PostgresTaskStore` backs the task registry, so every process sees the same tasks:

```ts
Task.configure({ customStore: new PostgresTaskStore({ connectionString }) });
```

`list` returns the newest tasks first. `update` holds the row lock while it applies the change, so
two processes updating one task never lose a write.

## Schema and migrations

Every store takes `connectionString` or `pool` (a `pg.Pool` you own; the store never ends a pool it
did not open) and `schemaName` (default `loopzero`). Stores of different families can share one
schema and one pool.

Each family (sessions, memory, memory vectors, usage, tasks) has its own migration ledger in the
schema, applied on first use under an advisory lock. A database migrated by a newer release fails
with `PostgresSchemaTooNewError`, and a migration recorded under a different name fails with
`PostgresSchemaDriftError`; both carry the `family`.

## Backup and restore

```ts
await backupPostgresStore({ connectionString, schemaName: "my_app", filePath: "my_app.ndjson" });
await restorePostgresStore({ connectionString, schemaName: "my_app_restored", filePath: "my_app.ndjson" });
```

A backup copies every family found in the schema from one `REPEATABLE READ` snapshot, so the stores
can keep working while it runs. The file is JSON lines: a header with each family's schema version,
one line per row, and an end marker with the row count. It is written next to `filePath` and renamed
into place, so a failed backup leaves no partial file.

A restore creates the tables in the target schema and loads the file in one transaction. It refuses
a target that already holds data (`PostgresTargetNotEmptyError`), a truncated or foreign file
(`PostgresBackupFormatError`) and a backup from a newer release (`PostgresSchemaTooNewError`), and in
each case writes nothing. Generated columns (the full-text projection) are rebuilt by the database,
and sequences are moved past the restored rows.

## Moving from the local stores

```ts
await importSqliteSessions({ sqliteFilePath: "/data/sessions.db", target: sessionStore });
await importMarkdownMemory({ cwd, memory, context: { userId: "paulo" } });
```

`importSqliteSessions` reads a `SqliteSessionStore` file read-only and copies each agent's records in
order. It refuses, before copying anything, when one of those agents already has records in the
target. `importMarkdownMemory` copies the SDK's markdown memory (`listMemoryFacts`) and keeps each
fact's id, so running it again adds only new facts. Run both while nothing writes to either side.

## Limits

- The SDK's memory search index (`Memory.openIndex`, SQLite with sqlite-vec, or Lance) is a
  projection of the markdown files and has no PostgreSQL backend; `PostgresMemory` replaces the
  memory adapter, not that index.
- Workflow snapshots have no injectable store in the SDK and stay in memory or JSON files.

## Tests

The suite runs against a real PostgreSQL when `LOOPZERO_PG_CONTRACT_URL` names one, for example a
`pgvector/pgvector:pg17` container on `127.0.0.1`. Without it, the tests that need a database are
skipped.
