# loopzero-storage-redis

Redis and Valkey storage for [`loopzero-sdk`](../sdk): a `SessionStore` that keeps agent sessions in
Redis, so a session started on one host resumes on another, and a `VectorStore` on the Redis query
engine.

## Install

```bash
pnpm add loopzero-storage-redis
```

## Sessions

```ts
import { Agent } from "loopzero-sdk";
import { RedisSessionStore } from "loopzero-storage-redis";

const agent = await Agent.create({
  apiKey: process.env.OPENROUTER_API_KEY,
  model: { id: "openrouter/google/gemini-2.5-flash-lite" },
  local: { sessionStore: new RedisSessionStore({ url: "redis://localhost:6379" }) },
});
```

- Each agent's records are a Redis list of their JSON, read back exactly as appended and in order.
  An append is one `RPUSH`, so a batch lands whole or not at all.
- A read that cannot reach the server rejects with `RedisStorageError` instead of returning an
  empty history. `isRetryable` is true when the connection was the cause.
- The single-writer lease is a key with an expiry (30 s by default) that the holder renews every
  10 s. A second store asking for a held agent gets `SessionBusyError`. A holder that dies stops
  renewing, so the session is free again once the expiry passes. Change both times with
  `lease: { ttlMs, renewEveryMs }`.
- `forkRecords` copies a session into a new id in one script that refuses a target with records.
- Keys are `<keyPrefix>session:records:<agentId>`, `...session:owner:<agentId>` and
  `...session:lease:<agentId>`. `keyPrefix` defaults to `loopzero:`.

## Vectors

```ts
import { RedisVectorStore } from "loopzero-storage-redis";

const store = new RedisVectorStore({ url: "redis://localhost:6379" });
await store.upsert("docs", [
  { id: "intro", vector: [0.1, 0.9, 0.2], text: "LoopZero runs agents.", metadata: { lang: "en" } },
]);
const matches = await store.query("docs", { vector: [0.1, 0.8, 0.3], filter: { lang: "en" } });
```

This needs a server with the query engine: Redis 8, Redis Stack, or Valkey with Valkey Search
(the `valkey/valkey-bundle` image has it).

- An index is a search index over hashes with an HNSW vector field on cosine distance, created on
  the first upsert with the first vector's dimension. A vector of another size rejects with
  `ConfigurationError` (`vector_dimension_mismatch`) and nothing of that batch is written.
- Vectors are kept as 32-bit floats. The store returns `1 - distance`, the cosine similarity.
- Metadata filters match a tag field holding the SHA-256 of each `[key, value]` pair, so a value
  matches only a value of the same type and no query escaping is needed. Filters run before the
  nearest-neighbour search, so a filtered query still returns up to `limit` matches.
- `deleteIndex` drops the search index and deletes its hashes.

## Connecting

Give a `url` (and optional `clientOptions` for `createClient` from `redis`), and the store creates
the client and closes it on `dispose`. Or give `client`, a client you created; the store connects
it if needed and never closes it. Both stores work with RESP2 and RESP3 clients.

A client the store creates retries a lost connection 20 times over about 17 seconds, then fails the calls
waiting on it. Pass `clientOptions.socket.reconnectStrategy` to change that.

## Testing

The contract suites from `loopzero-sdk/testing` run against a real server when
`LOOPZERO_REDIS_CONTRACT_URL` is set:

```bash
docker run -d -p 6379:6379 redis:8.4
LOOPZERO_REDIS_CONTRACT_URL=redis://127.0.0.1:6379 pnpm test
```

Against a server with no search module, set `LOOPZERO_REDIS_CONTRACT_VECTORS=0` to run only the
session cases.
