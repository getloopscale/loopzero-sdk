# loopzero-storage-postgres

PostgreSQL storage for [`loopzero-sdk`](../sdk): a `SessionStore` that keeps an agent's session
records in PostgreSQL instead of SQLite files on the local disk.

Use it when several hosts serve the same agents, or when sessions have to outlive the machine that
wrote them. An agent resumed on another host, with nothing on its disk, reads the history back from
the database.

## Install

```bash
pnpm add loopzero-storage-postgres pg
```

## Usage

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

Pass `pool` instead of `connectionString` to share a `pg.Pool` you own; the store never ends a pool
it did not open. `dispose()` ends the store's own pool.

## Behaviour

- Records are stored as text, so a session reads back byte for byte what the SQLite store would.
  Each append is one transaction, ordered by a sequence number.
- The schema lives in `schemaName` (default `loopzero`). Its migrations are versioned and applied on
  first use under a lock. A database migrated by a newer release fails with
  `PostgresSchemaTooNewError`, and a migration recorded under a different name fails with
  `PostgresSchemaDriftError`.
- One process writes a session at a time. The lease is a PostgreSQL advisory lock held for the
  session; a second writer gets `SessionBusyError`, and the server releases the lock when the
  holder's connection drops. Use a pooler in session mode: transaction mode breaks the lease.
- A read that cannot reach the database fails with `PostgresStorageError` instead of returning an
  empty history.

## Limits

Only sessions are stored here. Memory, usage records and knowledge still use the SDK's local
stores.

## Tests

The suite runs against a real PostgreSQL when `LOOPZERO_PG_CONTRACT_URL` names one, for example a
`pgvector/pgvector:pg17` container on `127.0.0.1`. Without it, the tests that need a database are
skipped.
