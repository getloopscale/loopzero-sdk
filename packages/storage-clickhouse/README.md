# loopzero-storage-clickhouse

ClickHouse storage for [`loopzero-sdk`](../sdk): a `SessionStore` that keeps agent sessions in a
ClickHouse table, next to the analytics you may already run there.

## Install

```bash
pnpm add loopzero-storage-clickhouse
```

## Use

```ts
import { Agent } from "loopzero-sdk";
import { ClickHouseSessionStore } from "loopzero-storage-clickhouse";

const agent = await Agent.create({
  apiKey: process.env.OPENROUTER_API_KEY,
  model: { id: "openrouter/google/gemini-2.5-flash-lite" },
  local: {
    sessionStore: new ClickHouseSessionStore({
      clientConfig: { url: "http://localhost:8123", username: "default", password: process.env.CLICKHOUSE_PASSWORD },
    }),
  },
});
```

Give `clientConfig` for a client the store creates and closes on `dispose`, or `client`, one you
created with `@clickhouse/client`; the store never closes that one.

## How it stores sessions

- The first call creates two tables, named after `tablePrefix` (default `loopzero_`):
  `session_records` (MergeTree) and `session_owners` (ReplacingMergeTree).
- An append is one `INSERT` of the batch, so it lands whole as one part. Each batch is stamped with
  the server's clock (`now64(9)`), so batches read back in the order the server received them,
  whichever host wrote them.
- Records are kept as their JSON text and come back exactly as appended.
- A read that cannot reach the server rejects with `ClickHouseStorageError` instead of returning
  an empty history. `isRetryable` is true when the connection was the cause.

## What it does not do

ClickHouse has no conditional write and no lock, so this store has no single-writer lease
(`acquire`, `release`) and no `forkRecords`. Both are optional in the `SessionStore` contract.
Run one writer per session, or pick a store with a lease (`loopzero-storage-postgres`,
`loopzero-storage-redis`, `loopzero-storage-mongodb`, `loopzero-storage-mysql`,
`loopzero-storage-dynamodb`) when several hosts may write one session.

## Testing

The contract suite from `loopzero-sdk/testing` runs against a real server when
`LOOPZERO_CLICKHOUSE_CONTRACT_URL` is set. It was run against ClickHouse 25.8:

```bash
docker run -d -p 8123:8123 -e CLICKHOUSE_PASSWORD=contract clickhouse/clickhouse-server:25.8
LOOPZERO_CLICKHOUSE_CONTRACT_URL=http://127.0.0.1:8123 pnpm test
```
