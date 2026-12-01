---
"loopzero-storage-postgres": minor
---

Keep memory, usage records and tasks in PostgreSQL too, with backup, restore and import from the local stores.

- `PostgresMemory` (and the `postgresMemory()` plugin) is a `MemoryAdapter` with full-text recall, and vector or hybrid recall through pgvector when given an embedder.
- `PostgresUsageStore` implements the SDK's `local.usageStore`, with `list` and `summarize` per agent and period.
- `PostgresTaskStore` backs the task registry through `Task.configure({ customStore })`.
- `backupPostgresStore` and `restorePostgresStore` copy every family of a schema to a file and back.
- `importSqliteSessions` copies a `SqliteSessionStore` file into `PostgresSessionStore`, and `importMarkdownMemory` copies the SDK's markdown memory into `PostgresMemory`.
- Each family keeps its own migration ledger, so a sessions-only database never needs pgvector.
