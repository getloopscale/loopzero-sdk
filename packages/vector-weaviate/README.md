# loopzero-vector-weaviate

A [Weaviate](https://weaviate.io) vector store for [`loopzero-sdk`](../sdk). Retrieval keeps its
passages in Weaviate collections instead of local files, so several hosts query the same indexes.

## Install

```bash
pnpm add loopzero-vector-weaviate weaviate-client
```

## Use

```ts
import weaviate from "weaviate-client";
import { WeaviateVectorStore } from "loopzero-vector-weaviate";

const store = new WeaviateVectorStore({ client: weaviate.connectToLocal() });

await store.upsert("docs", [
  { id: "intro", vector: [0.1, 0.9, 0.2], text: "LoopZero runs agents.", metadata: { lang: "en" } },
]);
const matches = await store.query("docs", { vector: [0.1, 0.8, 0.3], limit: 5, filter: { lang: "en" } });
```

`client` takes a `WeaviateClient` or the promise a connect helper returns (`connectToLocal`,
`connectToWeaviateCloud`, `connectToCustom`). The store never closes it. Pass the store wherever
`loopzero-sdk` takes a `VectorStore`.

## How it maps to Weaviate

- An index is a collection named `<collectionPrefix>_<index>_<hash>`: the index with every
  character Weaviate does not take turned into `_`, and eight hex digits of its SHA-256, so
  `docs-a` and `docs.a` never share one. The prefix defaults to `Loopzero` and has to start with a
  capital letter.
- The collection is created on the first upsert, with self-provided vectors and an HNSW index on
  cosine distance. Weaviate keeps no dimension per collection, so the first vector's size is kept
  in the collection's description; a vector of another size rejects with `ConfigurationError`
  (`vector_dimension_mismatch`) and nothing of that batch is written.
- Object ids are UUIDs made from the SHA-256 of the record id, which is kept in `lzId`.
- Filters match `lzPairs`, a `text[]` property with `field` tokenization holding
  `JSON.stringify([key, value])` for each metadata pair, so a value matches only a value of the
  same type.
- Weaviate reports cosine distance; the store returns `1 - distance`, the cosine similarity.

## Testing

The contract suite from `loopzero-sdk/testing` runs against a real server when
`LOOPZERO_WEAVIATE_CONTRACT_URL` is set:

```bash
docker run -d -p 8080:8080 -p 50051:50051 -e AUTHENTICATION_ANONYMOUS_ACCESS_ENABLED=true \
  -e DEFAULT_VECTORIZER_MODULE=none cr.weaviate.io/semitechnologies/weaviate:1.41.3
LOOPZERO_WEAVIATE_CONTRACT_URL=http://127.0.0.1:8080 pnpm test
```
