/**
 * `loopzero-vector-elasticsearch`: a `VectorStore` for `loopzero-sdk` whose indexes are
 * Elasticsearch indexes with a `dense_vector` field.
 *
 * @public
 */
import { Client, type ClientOptions } from "@elastic/elasticsearch";
import {
  checkVectorDimension,
  cosineFrom,
  DEFAULT_VECTOR_QUERY_LIMIT,
  lastRecordPerId,
  type VectorMatch,
  type VectorMetadataValue,
  type VectorQuery,
  type VectorRecord,
  type VectorStore,
  VectorStoreError,
  vectorFilterPairs,
  vectorIndexName,
  vectorMetadataPairs,
  vectorStoreCall,
} from "loopzero-sdk";

/** When a write becomes visible to queries. @public */
export type ElasticsearchRefresh = boolean | "wait_for";

/** What the engine takes as an index name, among the names it allows. */
const INDEX_NAME = /^[a-z0-9][a-z0-9._-]*$/;

/** Options for {@link ElasticsearchVectorStore}. @public */
export interface ElasticsearchVectorStoreOptions {
  /** A client you configured. Give this or `clientOptions`, not both. */
  readonly client?: Client;
  /** Options for a client the store creates, such as `{ node: "https://localhost:9200", auth: { apiKey } }`. */
  readonly clientOptions?: ClientOptions;
  /** Put before every index name to make the Elasticsearch index name. Default none. */
  readonly indexPrefix?: string;
  /**
   * The `refresh` of every write. `"wait_for"` (default) returns once the write is searchable,
   * without forcing a refresh; `true` forces one; `false` returns at once and a query may miss it.
   */
  readonly refresh?: ElasticsearchRefresh;
}

interface Source {
  lz_id: string;
  text: string;
  lz_metadata: Record<string, VectorMetadataValue>;
  lz_pairs: string[];
  vector: number[];
}

interface ResponseError {
  meta?: { statusCode?: number; body?: { error?: { type?: string } } };
}

function statusOf(error: unknown): number | undefined {
  return (error as ResponseError)?.meta?.statusCode;
}

function errorTypeOf(error: unknown): string | undefined {
  return (error as ResponseError)?.meta?.body?.error?.type;
}

/**
 * A `VectorStore` over Elasticsearch. Each index is an Elasticsearch index with a `dense_vector`
 * field on cosine similarity, created on the first upsert with the first vector's dimension.
 *
 * ```ts
 * const store = new ElasticsearchVectorStore({ clientOptions: { node: "http://localhost:9200" } });
 * await store.upsert("docs", [{ id: "a", vector: [0.1, 0.9], text: "..." }]);
 * ```
 *
 * Elasticsearch scores cosine as `(1 + cosine) / 2`; the store returns the cosine similarity.
 * Filters run inside the k-NN search, so a filtered query still returns up to `limit` matches.
 *
 * @public
 */
export class ElasticsearchVectorStore implements VectorStore {
  private readonly client: Client;
  private readonly prefix: string;
  private readonly refresh: ElasticsearchRefresh;

  constructor(options: ElasticsearchVectorStoreOptions = {}) {
    if (options.client !== undefined && options.clientOptions !== undefined) {
      throw new TypeError("ElasticsearchVectorStore: give `client` or `clientOptions`, not both");
    }
    this.client = options.client ?? new Client(options.clientOptions ?? {});
    this.prefix = options.indexPrefix ?? "";
    this.refresh = options.refresh ?? "wait_for";
  }

  async upsert(index: string, records: readonly VectorRecord[]): Promise<void> {
    return vectorStoreCall("elasticsearch", "upsert", index, async () => {
      const batch = lastRecordPerId(records);
      const first = batch[0];
      if (first === undefined) return;
      const name = this.name(index);
      const existing = await this.dimensionOf(name);
      for (const { vector } of batch) {
        checkVectorDimension(index, existing ?? first.vector.length, vector);
      }
      if (existing === undefined) await this.create(name, index, first.vector);
      const body = batch.flatMap((record) => [
        { index: { _index: name, _id: record.id } },
        {
          lz_id: record.id,
          text: record.text,
          lz_metadata: { ...(record.metadata ?? {}) },
          lz_pairs: vectorMetadataPairs(record.metadata),
          vector: [...record.vector],
        } satisfies Source,
      ]);
      const response = await this.client.bulk({ operations: body, refresh: this.refresh });
      if (response.errors) {
        const refused = response.items.flatMap((item) => {
          const result = Object.values(item)[0];
          return result?.error === undefined || result.error === null
            ? []
            : [{ id: String(result._id), error: result.error }];
        });
        throw new VectorStoreError("elasticsearch", "upsert", index, refused[0]?.error, {
          refusedIds: refused.map(({ id }) => id),
          detail: `Elasticsearch refused ${String(refused.length)} of ${String(batch.length)} records, and wrote the others: ${JSON.stringify(refused[0]?.error)}`,
        });
      }
    });
  }

  async query(index: string, query: VectorQuery): Promise<VectorMatch[]> {
    return vectorStoreCall("elasticsearch", "query", index, async () => {
      const conditions = vectorFilterPairs(query.filter);
      if (conditions === undefined) return [];
      const name = this.name(index);
      const dimension = await this.dimensionOf(name);
      if (dimension === undefined) return [];
      checkVectorDimension(index, dimension, query.vector);
      const limit = query.limit ?? DEFAULT_VECTOR_QUERY_LIMIT;
      const response = await this.client.search({
        index: name,
        size: limit,
        _source: ["lz_id", "text", "lz_metadata"],
        knn: {
          field: "vector",
          query_vector: [...query.vector],
          k: limit,
          num_candidates: Math.max(limit * 10, 100),
          ...(conditions.length === 0
            ? {}
            : { filter: conditions.map((any) => ({ terms: { lz_pairs: any } })) }),
        },
      });
      return response.hits.hits.map((hit) => {
        const source = hit._source as unknown as Source;
        return {
          id: source.lz_id,
          score: cosineFrom.halfShifted(Number(hit._score ?? 0)),
          text: source.text,
          metadata: source.lz_metadata ?? {},
        };
      });
    });
  }

  async delete(index: string, ids: readonly string[]): Promise<void> {
    return vectorStoreCall("elasticsearch", "delete", index, async () => {
      if (ids.length === 0) return;
      const name = this.name(index);
      if ((await this.dimensionOf(name)) === undefined) return;
      const response = await this.client.bulk({
        operations: ids.map((id) => ({ delete: { _index: name, _id: id } })),
        refresh: this.refresh,
      });
      // A delete of an absent id reports `not_found`, which the contract ignores.
      const failed = response.items.filter((item) => {
        const result = item.delete;
        return result?.error !== undefined && result.error !== null && result.status !== 404;
      });
      if (failed.length > 0) {
        throw new VectorStoreError("elasticsearch", "delete", index, failed[0]?.delete?.error, {
          refusedIds: failed.map((item) => String(item.delete?._id)),
          detail: `Elasticsearch refused ${String(failed.length)} deletes: ${JSON.stringify(failed[0])}`,
        });
      }
    });
  }

  async deleteIndex(index: string): Promise<void> {
    return vectorStoreCall("elasticsearch", "deleteIndex", index, async () => {
      try {
        await this.client.indices.delete({ index: this.name(index) });
      } catch (error) {
        if (statusOf(error) !== 404) throw error;
      }
    });
  }

  /**
   * The engine index for an index. A name the engine takes (lower case ASCII letters, digits, `.`,
   * `_` and `-`) is used as it is; any other gets a readable part and a hash of the whole name.
   */
  private name(index: string): string {
    return vectorIndexName(index, { prefix: this.prefix, keep: INDEX_NAME, maxLength: 255 });
  }

  /** The `vector` field's `dims`, or `undefined` when the index does not exist. */
  private async dimensionOf(name: string): Promise<number | undefined> {
    try {
      const response = await this.client.indices.getMapping({ index: name });
      const mapping = Object.values(response)[0] as
        | { mappings?: { properties?: { vector?: { dims?: number } } } }
        | undefined;
      return mapping?.mappings?.properties?.vector?.dims;
    } catch (error) {
      if (statusOf(error) === 404) return undefined;
      throw error;
    }
  }

  /** Creates the index. One another store created meanwhile is used if its dimension fits. */
  private async create(name: string, index: string, sample: readonly number[]): Promise<void> {
    try {
      await this.client.indices.create({
        index: name,
        mappings: {
          dynamic: "strict",
          properties: {
            lz_id: { type: "keyword" },
            text: { type: "text", index: false },
            lz_metadata: { type: "object", enabled: false },
            lz_pairs: { type: "keyword" },
            // Float HNSW: the default int8 quantization returns approximate cosine scores.
            vector: {
              type: "dense_vector",
              dims: sample.length,
              index: true,
              similarity: "cosine",
              index_options: { type: "hnsw" },
            },
          },
        },
      });
    } catch (error) {
      if (errorTypeOf(error) !== "resource_already_exists_exception") throw error;
      checkVectorDimension(index, (await this.dimensionOf(name)) ?? sample.length, sample);
    }
  }
}
