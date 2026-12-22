# loopzero-storage-mysql

MySQL storage for [`loopzero-sdk`](../sdk): a `SessionStore` that keeps agent sessions in MySQL 8, so
a session started on one host resumes on another.

## Install

```bash
pnpm add loopzero-storage-mysql
```

## Use

```ts
import { Agent } from "loopzero-sdk";
import { MysqlSessionStore } from "loopzero-storage-mysql";

const agent = await Agent.create({
  apiKey: process.env.OPENROUTER_API_KEY,
  model: { id: "openrouter/google/gemini-2.5-flash-lite" },
  local: { sessionStore: new MysqlSessionStore({ url: process.env.MYSQL_URL }) },
});
```

Give `url` (and optional `poolOptions` for `mysql2`), and the store creates a pool and ends it on
`dispose`. Or give `pool`, a `mysql2/promise` pool you created; the store never ends it.

## How it stores sessions

- The first call creates three InnoDB tables, named after `tablePrefix` (default `loopzero_`):
  `session_records`, `session_heads` and `session_owners`. Agent ids are stored as bytes
  (`VARBINARY`), so they compare byte for byte: `"x"`, `"x "` and `"X"` are three agents. Agent and
  owner ids are up to 512 characters. Tables created by 0.1.1 stored agent ids as padded text and
  are converted on first use.
- Records are stored as text and read back exactly as appended, in append order.
- An append is one transaction that first locks the agent's row in `session_heads`, so two hosts
  appending to one agent never interleave inside a batch.
- A read that cannot reach the server rejects with `MysqlStorageError` instead of returning an
  empty history. `isRetryable` is true when the connection was the cause.
- One process writes a session at a time. The lease is a named lock (`GET_LOCK`) held on a
  dedicated connection. A second store asking for a held agent gets `SessionBusyError`, and the
  lock ends with its connection, so a crashed process never leaves a session locked.
- `forkRecords` copies a session into a new id inside one transaction that refuses a target with
  records.

## Testing

The contract suite from `loopzero-sdk/testing` runs against a real server when
`LOOPZERO_MYSQL_CONTRACT_URL` is set. It was run against MySQL 8.4:

```bash
docker run -d -p 3306:3306 -e MYSQL_ROOT_PASSWORD=contract -e MYSQL_DATABASE=loopzero mysql:8.4
LOOPZERO_MYSQL_CONTRACT_URL='mysql://root:contract@127.0.0.1:3306/loopzero?allowPublicKeyRetrieval=true' pnpm test
```

`allowPublicKeyRetrieval` is there because the test server has no TLS. Against a real server,
connect over TLS instead.
