# loopzero-vector-qdrant

A [Qdrant](https://qdrant.tech) vector store for [`loopzero-sdk`](../sdk). Retrieval keeps its
passages in Qdrant collections instead of local files, so several hosts query the same indexes.

## Install

```bash
pnpm add loopzero-vector-qdrant
```

## Use

```ts
import { QdrantVectorStore } from "loopzero-vector-qdrant";

const store = new QdrantVectorStore({
  clientParams: { url: "http://localhost:6333", apiKey: process.env.QDRANT_API_KEY },
  collectionPrefix: "agent_",
});

await store.upsert("docs", [
  { id: "intro", vector: [0.1, 0.9, 0.2], text: "LoopZero runs agents.", metadata: { lang: "en" } },
]);
const matches = await store.query("docs", { vector: [0.1, 0.8, 0.3], limit: 5, filter: { lang: "en" } });
```

Pass it wherever `loopzero-sdk` takes a `VectorStore`. Give `client` instead of `clientParams` to
share a `QdrantClient` you already have.

## How it maps to Qdrant

- An index is the collection `<collectionPrefix><index>`, created on the first upsert with cosine
  distance and the first vector's size. A vector of another size rejects with `ConfigurationError`
  (`vector_dimension_mismatch`) and nothing of that batch is written.
- Qdrant point ids are UUIDs, so each record's point id is a UUID made from the SHA-256 of its id.
  The record id, its text and its metadata are in the payload.
- Filters match the `lz_pairs` payload field, which holds each metadata pair as
  `JSON.stringify([key, value])` and carries a keyword index. A value matches only a value of the
  same type, and a list matches any of its values.
- Scores are Qdrant's cosine similarity, from -1 to 1. Writes use `wait: true`, so a query right
  after an upsert sees it.

## Testing

The contract suite from `loopzero-sdk/testing` runs against a real server when
`LOOPZERO_QDRANT_CONTRACT_URL` is set:

```bash
docker run -d -p 6333:6333 qdrant/qdrant:v1.21.0
LOOPZERO_QDRANT_CONTRACT_URL=http://127.0.0.1:6333 pnpm test
```
