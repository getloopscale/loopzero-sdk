# loopzero-vector-chroma

A [Chroma](https://www.trychroma.com) vector store for [`loopzero-sdk`](../sdk). Retrieval keeps its
passages in Chroma collections instead of local files, so several hosts query the same indexes.

## Install

```bash
pnpm add loopzero-vector-chroma
```

## Use

```ts
import { ChromaVectorStore } from "loopzero-vector-chroma";

const store = new ChromaVectorStore({
  clientArgs: { host: "localhost", port: 8000 },
  collectionPrefix: "agent-",
});

await store.upsert("docs", [
  { id: "intro", vector: [0.1, 0.9, 0.2], text: "LoopZero runs agents.", metadata: { lang: "en" } },
]);
const matches = await store.query("docs", { vector: [0.1, 0.8, 0.3], limit: 5, filter: { lang: "en" } });
```

Pass it wherever `loopzero-sdk` takes a `VectorStore`. Give `client` instead of `clientArgs` to
share a `ChromaClient` you already have. The store sends its own vectors, so the collections have no
embedding function.

## How it maps to Chroma

- An index is the collection `<collectionPrefix><index>`, created on the first upsert with cosine
  distance. The first vector's size is kept in the collection's metadata as `lz_dimension`; a vector
  of another size rejects with `ConfigurationError` (`vector_dimension_mismatch`) and nothing of
  that batch is written.
- Each record's metadata is kept whole as JSON in `lz_metadata`, and as pairs in `lz_pairs`, a
  string list holding `JSON.stringify([key, value])` for each pair. Filters match `lz_pairs` with
  `$contains`, so a value matches only a value of the same type.
- Chroma reports cosine distance; the store returns `1 - distance`, the cosine similarity from -1 to
  1.

## Testing

The contract suite from `loopzero-sdk/testing` runs against a real server when
`LOOPZERO_CHROMA_CONTRACT_URL` is set:

```bash
docker run -d -p 8000:8000 chromadb/chroma
LOOPZERO_CHROMA_CONTRACT_URL=http://127.0.0.1:8000 pnpm test
```
