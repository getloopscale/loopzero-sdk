# loopzero-storage-dynamodb

DynamoDB storage for [`loopzero-sdk`](../sdk): a `SessionStore` that keeps agent sessions in one
DynamoDB table, so a session started on one host resumes on another.

## Install

```bash
pnpm add loopzero-storage-dynamodb
```

## Use

```ts
import { Agent } from "loopzero-sdk";
import { DynamoSessionStore } from "loopzero-storage-dynamodb";

const agent = await Agent.create({
  apiKey: process.env.OPENROUTER_API_KEY,
  model: { id: "openrouter/google/gemini-2.5-flash-lite" },
  local: { sessionStore: new DynamoSessionStore({ tableName: "agent_sessions" }) },
});
```

Give `clientConfig` for a `DynamoDBClient` the store creates (region, credentials, endpoint), or
`client`, one you created; the store never destroys a client it did not create.

## The table

One table holds every agent: partition key `pk` and sort key `sk`, both strings. Create it with
your infrastructure code. For local work and tests, `createTable: true` creates it on demand
billing when the first call finds it missing.

## How it stores sessions

- Each append takes the next number from a counter item per agent, writes the batch under that
  number as binary chunks of up to 350 KB, and writes a marker item last. A read keeps only
  batches with a marker, so a batch is seen whole or not at all, at any size, with no transaction.
- Reads are strongly consistent. Records are kept as their JSON text and come back exactly as
  appended.
- A read that cannot reach DynamoDB rejects with `DynamoStorageError` instead of returning an empty
  history. `isRetryable` is true for throttling and connection failures.
- The single-writer lease is an item with an expiry (30 s by default) that the holder renews every
  10 s. DynamoDB has no server clock to compare with, so the expiry uses the hosts' clocks: keep
  them synchronised. A second store asking for a held agent gets `SessionBusyError`; a holder that
  dies stops renewing, and the session is free again once the expiry passes.
- `forkRecords` copies a session into an id that was never written.

## Testing

The contract suite from `loopzero-sdk/testing` runs against DynamoDB Local when
`LOOPZERO_DYNAMODB_CONTRACT_ENDPOINT` is set:

```bash
docker run -d -p 8000:8000 amazon/dynamodb-local -jar DynamoDBLocal.jar -inMemory -sharedDb
LOOPZERO_DYNAMODB_CONTRACT_ENDPOINT=http://127.0.0.1:8000 pnpm test
```

It was not run against DynamoDB in an AWS account.
