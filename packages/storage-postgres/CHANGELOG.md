# Changelog

## [Unreleased]

### Added

- `PostgresMemory` and the `postgresMemory()` plugin keep an agent's long-term memory in PostgreSQL, with full-text recall and, given an embedder, vector and hybrid recall through pgvector. `PostgresExtensionUnavailableError` reports a missing `vector` extension.
- `PostgresUsageStore` stores one usage record per run through the SDK's `local.usageStore`, with `list` and `summarize` per agent and period.
- `PostgresTaskStore` backs the task registry through `Task.configure({ customStore })`.
- `backupPostgresStore` and `restorePostgresStore` copy every storage family of a schema to a JSON-lines file and back, refusing a non-empty target (`PostgresTargetNotEmptyError`) or a damaged file (`PostgresBackupFormatError`).
- `importSqliteSessions` copies a `SqliteSessionStore` file into `PostgresSessionStore`, and `importMarkdownMemory` copies the SDK's markdown memory into `PostgresMemory`.
- `PostgresSessionStore` keeps agent sessions in PostgreSQL (`local.sessionStore`), with versioned migrations, `PostgresSchemaTooNewError` on a newer schema, `PostgresSchemaDriftError` on a renamed migration, and a single-writer lease on an advisory lock.
