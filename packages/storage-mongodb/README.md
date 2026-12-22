# loopzero-storage-mongodb

MongoDB storage for [`loopzero-sdk`](../sdk): a `SessionStore` that keeps agent sessions in MongoDB,
so a session started on one host resumes on another, and a `VectorStore` with exact cosine search.

## Install

```bash
pnpm add loopzero-storage-mongodb
```

## Sessions

```ts
import { Agent } from "loopzero-sdk";
import { MongoSessionStore } from "loopzero-storage-mongodb";

const agent = await Agent.create({
  apiKey: process.env.OPENROUTER_API_KEY,
  model: { id: "openrouter/google/gemini-2.5-flash-lite" },
  local: { sessionStore: new MongoSessionStore({ url: "mongodb://localhost:27017" }) },
});
```

- Each append is one document holding the batch, numbered by a counter per agent. A batch lands
  whole or not at all, two hosts appending to one agent never interleave inside a batch, and no
  replica set or transaction is needed. A batch has MongoDB's 16 MiB document limit.
- Records are kept as their JSON text and read back exactly as appended.
- A read that cannot reach the server rejects with `MongoStorageError` instead of returning an
  empty history. `isRetryable` is true for network and server selection failures.
- The single-writer lease is a document with an expiry (30 s by default), compared with the
  server's clock, that the holder renews every 10 s. A second store asking for a held agent gets
  `SessionBusyError`; a holder that dies stops renewing, and the session is free again once the
  expiry passes. Change both times with `lease: { ttlMs, renewEveryMs }`.
- `forkRecords` copies a session into an id that was never written.
- Collections, after `collectionPrefix` (default `loopzero_`): `session_batches`, `session_heads`,
  `session_owners`, `session_leases`, in the database `database` (default `loopzero`).

## Vectors

```ts
import { MongoVectorStore } from "loopzero-storage-mongodb";

const store = new MongoVectorStore({ url: "mongodb://localhost:27017" });
await store.upsert("docs", [
  { id: "intro", vector: [0.1, 0.9, 0.2], text: "LoopZero runs agents.", metadata: { lang: "en" } },
]);
const matches = await store.query("docs", { vector: [0.1, 0.8, 0.3], filter: { lang: "en" } });
```

- The search is exact: the server filters by index and metadata through a MongoDB index, computes
  the cosine of every record left, and returns the closest. It needs no Atlas and no search node,
  and a query sees a write as soon as the upsert resolves.
- It reads every record the filter keeps, so it suits indexes up to the hundreds of thousands of
  records. Past that, an approximate index answers faster: Atlas Vector Search, or one of the
  `loopzero-vector-*` packages.
- An index takes the dimension of its first vector. A vector of another size rejects with
  `ConfigurationError` (`vector_dimension_mismatch`) and nothing of that batch is written.
- Metadata filters match `lz_pairs`, a list of `JSON.stringify([key, value])`, so a value matches
  only a value of the same type.
- Collections: `vectors` (every index) and `vector_indexes` (the dimension of each).

## Connecting

Give a `url` (and optional `clientOptions`), and the store creates the client and closes it on
`dispose`. Or give `client`, a `MongoClient` you created; the store connects it and never closes it.

## Testing

The contract suites from `loopzero-sdk/testing` run against a real server when
`LOOPZERO_MONGODB_CONTRACT_URL` is set. They were run against MongoDB 8.0:

```bash
docker run -d -p 27017:27017 mongo:8.0
LOOPZERO_MONGODB_CONTRACT_URL=mongodb://127.0.0.1:27017 pnpm test
```
