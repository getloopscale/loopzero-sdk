# Changelog

## 0.1.1

### Patch Changes

- Updated dependencies [[`9c5b093`](https://github.com/getloopscale/loopzero-sdk/commit/9c5b0931d0d741c7026ebdae2a604dbbf944b660)]:
  - loopzero-sdk@0.3.0

## 0.1.0

### Minor Changes

- `PostgresMemory` searches vectors through a pgvector HNSW index instead of an exact scan. The index is built per embedding model and dimension when a store with that embedder opens, over `vector` up to 2,000 dimensions and `halfvec` up to 4,000; a larger dimension keeps the exact scan. Migration 2 of the memory vector family records the indexes in `memory_vector_indexes`. With pgvector 0.8 or newer a recall narrowed to one user keeps scanning until it fills its limit. New options: `vectorIndex: "exact"` turns the index off, and `efSearch` (default 100) sets the candidate list per search. `status()` reports `vectorIndex` as `"hnsw"`, `"exact"` or `"none"`. The tenant filter of every memory query is now written as `=` or `IS NULL` instead of `IS NOT DISTINCT FROM`, because the planner had no estimate for the latter and scanned every fact of a large scope instead of using the index.

- Add `PostgresMemoryIndexStore`, which keeps the SDK's memory index (`memory_search`, `Memory.openIndex`) in PostgreSQL instead of the SQLite file under the memory root. Pass it as `memory.index.store` or as `store` to `Memory.openIndex`, and no `.index/memory.sqlite` is created. Search returns what the SQLite index returns for the same files: keyword relevance is BM25 with the constants of SQLite FTS5, over tokens cut as FTS5 cuts them, and vectors are compared by L2 distance as sqlite-vec does. With an embedding, the store creates the `vector` extension and an HNSW index per embedding dimension (`vectorIndex: "exact"` turns it off, `efSearch` sets the candidate list). Each memory root keeps its own rows. Two new migration families, `memory_index` and `memory_index_vectors`, hold the tables; the index is derived from the markdown files and is not part of a backup.

- New package `loopzero-storage-postgres` with `PostgresSessionStore`, a `SessionStore` that keeps session records in PostgreSQL. Pass it as `local.sessionStore`. It passes the same conformance suite as `SqliteSessionStore` and returns each record exactly as it was appended. Versioned migrations run on first use under an advisory lock. A schema from a newer release is refused with `PostgresSchemaTooNewError`, and a hand-edited one with `PostgresSchemaDriftError`. The store also implements the single-writer lease as a PostgreSQL advisory lock, which the server drops if the holder's connection dies.

- Keep memory, usage records and tasks in PostgreSQL too, with backup, restore and import from the local stores.
  
  - `PostgresMemory` (and the `postgresMemory()` plugin) is a `MemoryAdapter` with full-text recall, and vector or hybrid recall through pgvector when given an embedder.
  - `PostgresUsageStore` implements the SDK's `local.usageStore`, with `list` and `summarize` per agent and period.
  - `PostgresTaskStore` backs the task registry through `Task.configure({ customStore })`.
  - `backupPostgresStore` and `restorePostgresStore` copy every family of a schema to a file and back.
  - `importSqliteSessions` copies a `SqliteSessionStore` file into `PostgresSessionStore`, and `importMarkdownMemory` copies the SDK's markdown memory into `PostgresMemory`.
  - Each family keeps its own migration ledger, so a sessions-only database never needs pgvector.

### Patch Changes

- Updated dependencies [`286343f`, [`603e425`](https://github.com/getloopscale/loopzero-sdk/commit/603e425086564ec3fe3927891c43a9ed76211b47), `286343f`, [`09726aa`](https://github.com/getloopscale/loopzero-sdk/commit/09726aa6fc3733c074a728e4edb54cde85b62ee9), `286343f`, `286343f`, `286343f`, `286343f`, `286343f`, `286343f`, `286343f`, `286343f`, `286343f`, `286343f`, [`a4cbd73`](https://github.com/getloopscale/loopzero-sdk/commit/a4cbd73c6aab8f40735be6ab216491f42c9c7de7), `286343f`, [`3407fd6`](https://github.com/getloopscale/loopzero-sdk/commit/3407fd638347e1d05cb59a7e023c4b4b55a6358a), `286343f`, `286343f`, `286343f`]:
  - loopzero-sdk@0.2.0

## [Unreleased]

### Added

- `PostgresMemory` and the `postgresMemory()` plugin keep an agent's long-term memory in PostgreSQL, with full-text recall and, given an embedder, vector and hybrid recall through pgvector. `PostgresExtensionUnavailableError` reports a missing `vector` extension.
- `PostgresUsageStore` stores one usage record per run through the SDK's `local.usageStore`, with `list` and `summarize` per agent and period.
- `PostgresTaskStore` backs the task registry through `Task.configure({ customStore })`.
- `backupPostgresStore` and `restorePostgresStore` copy every storage family of a schema to a JSON-lines file and back, refusing a non-empty target (`PostgresTargetNotEmptyError`) or a damaged file (`PostgresBackupFormatError`).
- `importSqliteSessions` copies a `SqliteSessionStore` file into `PostgresSessionStore`, and `importMarkdownMemory` copies the SDK's markdown memory into `PostgresMemory`.
- `PostgresSessionStore` keeps agent sessions in PostgreSQL (`local.sessionStore`), with versioned migrations, `PostgresSchemaTooNewError` on a newer schema, `PostgresSchemaDriftError` on a renamed migration, and a single-writer lease on an advisory lock.
