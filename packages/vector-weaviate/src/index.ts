/**
 * `loopzero-vector-weaviate`: a `VectorStore` for `loopzero-sdk` whose indexes are Weaviate
 * collections.
 *
 * @public
 */
import { createHash } from "node:crypto";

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
  vectorMetadataPairs,
  vectorStoreCall,
} from "loopzero-sdk";
import { type Collection, configure, Filters, type WeaviateClient } from "weaviate-client";

/** Options for {@link WeaviateVectorStore}. @public */
export interface WeaviateVectorStoreOptions {
  /**
   * The client, or the promise `weaviate.connectToLocal()` and the other connect helpers return.
   * The store never closes it.
   */
  readonly client: WeaviateClient | Promise<WeaviateClient>;
  /**
   * The first part of every collection name. Weaviate names start with a capital letter and hold
   * only letters, digits and `_`. Default `"Loopzero"`.
   */
  readonly collectionPrefix?: string;
}

type Properties = {
  lzId: string;
  text: string;
  lzMetadata: string;
  lzPairs: string[];
};

type RecordMetadata = Readonly<Record<string, VectorMetadataValue>>;

const NAME_PREFIX = /^[A-Z][A-Za-z0-9_]*$/;

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Weaviate object ids are UUIDs; the record id goes in `lzId`. */
function objectId(id: string): string {
  const hex = sha256(id);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * The Weaviate client reports a server it cannot reach only in the text of its error (a
 * `WeaviateStartUpError` or a query error saying "fetch failed", or a gRPC `UNAVAILABLE`), with no
 * cause to read.
 */
function isWeaviateConnectionFailure(error: unknown): boolean {
  return (
    error instanceof Error &&
    /fetch failed|ECONNREFUSED|ECONNRESET|ETIMEDOUT|UNAVAILABLE/.test(error.message)
  );
}

/**
 * The collection for an index: the prefix, `_`, then the index with every character Weaviate does
 * not take turned into `_`, then `_` and eight hex digits of the index's SHA-256, so two indexes
 * that differ only in such characters never share a collection.
 */
function collectionName(prefix: string, index: string): string {
  return `${prefix}_${index.replace(/[^A-Za-z0-9_]/g, "_")}_${sha256(index).slice(0, 8)}`;
}

/** Weaviate keeps no dimension per collection, so the store keeps it in the description. */
function describeDimension(dimension: number): string {
  return JSON.stringify({ lz_dimension: dimension });
}

function dimensionFrom(description: string | undefined, name: string): number {
  const dimension = Number(
    (JSON.parse(description ?? "{}") as { lz_dimension?: unknown }).lz_dimension,
  );
  if (!Number.isInteger(dimension) || dimension <= 0) {
    throw new Error(
      `Weaviate collection ${name} has no lz_dimension in its description; it was not created by WeaviateVectorStore`,
    );
  }
  return dimension;
}

/**
 * A `VectorStore` over Weaviate. Each index is a collection with self-provided vectors and an HNSW
 * index on cosine distance, created on the first upsert.
 *
 * ```ts
 * import weaviate from "weaviate-client";
 *
 * const store = new WeaviateVectorStore({ client: weaviate.connectToLocal() });
 * await store.upsert("docs", [{ id: "a", vector: [0.1, 0.9], text: "..." }]);
 * ```
 *
 * Weaviate reports cosine distance; the store returns `1 - distance`, the cosine similarity.
 *
 * @public
 */
export class WeaviateVectorStore implements VectorStore {
  private readonly client: Promise<WeaviateClient>;
  private readonly prefix: string;

  constructor(options: WeaviateVectorStoreOptions) {
    const prefix = options.collectionPrefix ?? "Loopzero";
    if (!NAME_PREFIX.test(prefix)) {
      throw new TypeError(
        `WeaviateVectorStore: collectionPrefix ${JSON.stringify(prefix)} has to start with a capital letter and hold only letters, digits and _`,
      );
    }
    this.client = Promise.resolve(options.client);
    this.prefix = prefix;
  }

  async upsert(index: string, records: readonly VectorRecord[]): Promise<void> {
    return vectorStoreCall(
      "weaviate",
      "upsert",
      index,
      async () => {
        const batch = lastRecordPerId(records);
        const first = batch[0];
        if (first === undefined) return;
        const existing = await this.dimension(index);
        const dimension = existing ?? first.vector.length;
        for (const { vector } of batch) checkVectorDimension(index, dimension, vector);
        if (existing === undefined) await this.create(index, first.vector);
        const collection = await this.collection(index);
        const result = await collection.data.insertMany(
          batch.map((record) => ({
            id: objectId(record.id),
            vectors: [...record.vector],
            properties: {
              lzId: record.id,
              text: record.text,
              lzMetadata: JSON.stringify(record.metadata ?? {}),
              lzPairs: vectorMetadataPairs(record.metadata),
            },
          })),
        );
        if (result.hasErrors) {
          const refused = Object.entries(result.errors).map(([position, error]) => ({
            id: batch[Number(position)]?.id ?? position,
            error,
          }));
          throw new VectorStoreError("weaviate", "upsert", index, refused[0]?.error, {
            refusedIds: refused.map(({ id }) => id),
            detail: `Weaviate refused ${String(refused.length)} of ${String(batch.length)} records, and wrote the others: ${refused[0]?.error.message ?? "no message"}`,
          });
        }
      },
      isWeaviateConnectionFailure,
    );
  }

  async query(index: string, query: VectorQuery): Promise<VectorMatch[]> {
    return vectorStoreCall(
      "weaviate",
      "query",
      index,
      async () => {
        const conditions = vectorFilterPairs(query.filter);
        if (conditions === undefined) return [];
        const dimension = await this.dimension(index);
        if (dimension === undefined) return [];
        checkVectorDimension(index, dimension, query.vector);
        const collection = await this.collection(index);
        const filters = conditions.map((any) =>
          collection.filter.byProperty("lzPairs").containsAny(any),
        );
        const result = await collection.query.nearVector([...query.vector], {
          limit: query.limit ?? DEFAULT_VECTOR_QUERY_LIMIT,
          returnMetadata: ["distance"],
          returnProperties: ["lzId", "text", "lzMetadata"],
          ...(filters.length === 0 ? {} : { filters: Filters.and(...filters) }),
        });
        return result.objects.map((object) => ({
          id: object.properties.lzId,
          score: cosineFrom.distance(object.metadata?.distance ?? 1),
          text: object.properties.text,
          metadata: JSON.parse(object.properties.lzMetadata) as RecordMetadata,
        }));
      },
      isWeaviateConnectionFailure,
    );
  }

  async delete(index: string, ids: readonly string[]): Promise<void> {
    return vectorStoreCall(
      "weaviate",
      "delete",
      index,
      async () => {
        if (ids.length === 0 || (await this.dimension(index)) === undefined) return;
        const collection = await this.collection(index);
        await collection.data.deleteMany(collection.filter.byId().containsAny(ids.map(objectId)));
      },
      isWeaviateConnectionFailure,
    );
  }

  async deleteIndex(index: string): Promise<void> {
    return vectorStoreCall(
      "weaviate",
      "deleteIndex",
      index,
      async () => {
        const client = await this.client;
        const name = collectionName(this.prefix, index);
        if (await client.collections.exists(name)) await client.collections.delete(name);
      },
      isWeaviateConnectionFailure,
    );
  }

  private async collection(index: string): Promise<Collection<Properties, string>> {
    return (await this.client).collections.use<string, Properties>(
      collectionName(this.prefix, index),
    );
  }

  /** The index's dimension, or `undefined` when its collection does not exist. */
  private async dimension(index: string): Promise<number | undefined> {
    const client = await this.client;
    const name = collectionName(this.prefix, index);
    if (!(await client.collections.exists(name))) return undefined;
    const config = await client.collections.use(name).config.get();
    return dimensionFrom(config.description, name);
  }

  /** Creates the collection. One another store created meanwhile is used as it is. */
  private async create(index: string, sample: readonly number[]): Promise<void> {
    const client = await this.client;
    const name = collectionName(this.prefix, index);
    try {
      await client.collections.create<Properties>({
        name,
        description: describeDimension(sample.length),
        vectorizers: configure.vectors.selfProvided({
          vectorIndexConfig: configure.vectorIndex.hnsw({ distanceMetric: "cosine" }),
        }),
        properties: [
          { name: "lzId", dataType: "text", tokenization: "field", skipVectorization: true },
          { name: "text", dataType: "text", skipVectorization: true },
          { name: "lzMetadata", dataType: "text", indexFilterable: false, indexSearchable: false },
          { name: "lzPairs", dataType: "text[]", tokenization: "field", skipVectorization: true },
        ],
      });
    } catch (error) {
      if (!(await client.collections.exists(name))) throw error;
      checkVectorDimension(index, (await this.dimension(index)) ?? sample.length, sample);
    }
  }
}
