# loopzero-vector-elasticsearch

An [Elasticsearch](https://www.elastic.co/elasticsearch) vector store for [`loopzero-sdk`](../sdk).
Retrieval keeps its passages in Elasticsearch indexes instead of local files, so several hosts query
the same indexes.

## Install

```bash
pnpm add loopzero-vector-elasticsearch
```

## Use

```ts
import { ElasticsearchVectorStore } from "loopzero-vector-elasticsearch";

const store = new ElasticsearchVectorStore({
  clientOptions: { node: "https://localhost:9200", auth: { apiKey: process.env.ELASTIC_API_KEY ?? "" } },
  indexPrefix: "agent-",
});

await store.upsert("docs", [
  { id: "intro", vector: [0.1, 0.9, 0.2], text: "LoopZero runs agents.", metadata: { lang: "en" } },
]);
const matches = await store.query("docs", { vector: [0.1, 0.8, 0.3], limit: 5, filter: { lang: "en" } });
```

Pass it wherever `loopzero-sdk` takes a `VectorStore`. Give `client` instead of `clientOptions` to
share a `Client` you already have.

## How it maps to Elasticsearch

- An index is the Elasticsearch index `<indexPrefix><index>`, created on the first upsert with
  strict mappings and a `dense_vector` field on cosine similarity with the first vector's dimension.
  The field uses float HNSW (`index_options.type: "hnsw"`), because the default int8 quantization
  returns approximate scores. A vector of another size rejects with `ConfigurationError`
  (`vector_dimension_mismatch`) and nothing of that batch is written.
- The document id is the record id.
- Filters match `lz_pairs`, a keyword field holding `JSON.stringify([key, value])` for each metadata
  pair, so a value matches only a value of the same type. They run inside the kNN search, so a
  filtered query still returns up to `limit` matches.
- Elasticsearch scores cosine as `(1 + cosine) / 2`; the store returns the cosine similarity, from
  -1 to 1.
- Writes use `refresh: "wait_for"` by default, so a query after an upsert sees it. Set `refresh` to
  `false` for bulk loads that do not need that.

## Testing

The contract suite from `loopzero-sdk/testing` runs against a real server when
`LOOPZERO_ELASTICSEARCH_CONTRACT_URL` is set:

```bash
docker run -d -p 9200:9200 -e discovery.type=single-node -e xpack.security.enabled=false \
  docker.elastic.co/elasticsearch/elasticsearch:9.2.0
LOOPZERO_ELASTICSEARCH_CONTRACT_URL=http://127.0.0.1:9200 pnpm test
```
