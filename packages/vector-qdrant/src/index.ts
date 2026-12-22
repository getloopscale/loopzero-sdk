/**
 * `loopzero-vector-qdrant`: a `VectorStore` for `loopzero-sdk` whose indexes are Qdrant
 * collections.
 *
 * @public
 */
import { createHash } from "node:crypto";

import { QdrantClient, type QdrantClientParams } from "@qdrant/js-client-rest";
import {
  checkVectorDimension,
  DEFAULT_VECTOR_QUERY_LIMIT,
  lastRecordPerId,
  type VectorMatch,
  type VectorMetadataValue,
  type VectorQuery,
  type VectorRecord,
  type VectorStore,
  vectorFilterPairs,
  vectorIndexName,
  vectorMetadataPairs,
  vectorStoreCall,
} from "loopzero-sdk";

/** What Qdrant takes in a collection name: no `<>:"/\\|?*` and no control characters. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the control characters are what it refuses
const COLLECTION_NAME = /^[^<>:"/\\|?*\u0000-\u001f]+$/;

/** Options for {@link QdrantVectorStore}. @public */
export interface QdrantVectorStoreOptions {
  /** A client you configured. Give this or `clientParams`, not both. */
  readonly client?: QdrantClient;
  /** Parameters for a client the store creates, such as `{ url, apiKey }`. */
  readonly clientParams?: QdrantClientParams;
  /** Put before every index name to make the collection name, such as `"agent_"`. Default none. */
  readonly collectionPrefix?: string;
}

/** The payload each point carries. */
interface Payload {
  readonly lz_id: string;
  readonly text: string;
  readonly metadata: Readonly<Record<string, VectorMetadataValue>>;
  readonly lz_pairs: readonly string[];
}

const PAIRS_FIELD = "lz_pairs";

/**
 * Qdrant point ids are unsigned integers or UUIDs. A record id is any string, so the point id is a
 * UUID made from its SHA-256, and the record id travels in the payload.
 */
function pointId(id: string): string {
  const hex = createHash("sha256").update(id).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function statusOf(error: unknown): number | undefined {
  const status = (error as { status?: unknown })?.status;
  return typeof status === "number" ? status : undefined;
}

/**
 * A `VectorStore` over Qdrant. Each index is a collection with cosine distance, created on the first
 * upsert with the first vector's dimension, and a keyword index on the metadata pairs that filters
 * match.
 *
 * ```ts
 * const store = new QdrantVectorStore({ clientParams: { url: "http://localhost:6333" } });
 * await store.upsert("docs", [{ id: "a", vector: [0.1, 0.9], text: "..." }]);
 * ```
 *
 * Scores are Qdrant's cosine similarity. An upsert writes with `wait: true`, so a query that follows
 * sees it.
 *
 * @public
 */
export class QdrantVectorStore implements VectorStore {
  private readonly client: QdrantClient;
  private readonly prefix: string;

  constructor(options: QdrantVectorStoreOptions = {}) {
    if (options.client !== undefined && options.clientParams !== undefined) {
      throw new TypeError("QdrantVectorStore: give `client` or `clientParams`, not both");
    }
    this.client = options.client ?? new QdrantClient(options.clientParams ?? {});
    this.prefix = options.collectionPrefix ?? "";
  }

  async upsert(index: string, records: readonly VectorRecord[]): Promise<void> {
    return vectorStoreCall("qdrant", "upsert", index, async () => {
      const batch = lastRecordPerId(records);
      const first = batch[0];
      if (first === undefined) return;
      const collection = this.collection(index);
      const dimension = (await this.dimensionOf(collection)) ?? first.vector.length;
      for (const { vector } of batch) checkVectorDimension(index, dimension, vector);
      await this.ensureCollection(collection, index, first.vector);
      await this.client.upsert(collection, {
        wait: true,
        points: batch.map((record) => ({
          id: pointId(record.id),
          vector: [...record.vector],
          payload: {
            lz_id: record.id,
            text: record.text,
            metadata: record.metadata ?? {},
            lz_pairs: vectorMetadataPairs(record.metadata),
          } satisfies Payload,
        })),
      });
    });
  }

  async query(index: string, query: VectorQuery): Promise<VectorMatch[]> {
    return vectorStoreCall("qdrant", "query", index, async () => {
      const conditions = vectorFilterPairs(query.filter);
      if (conditions === undefined) return [];
      const collection = this.collection(index);
      const dimension = await this.dimensionOf(collection);
      if (dimension === undefined) return [];
      checkVectorDimension(index, dimension, query.vector);
      const result = await this.client.query(collection, {
        query: [...query.vector],
        limit: query.limit ?? DEFAULT_VECTOR_QUERY_LIMIT,
        with_payload: true,
        ...(conditions.length === 0
          ? {}
          : { filter: { must: conditions.map((any) => ({ key: PAIRS_FIELD, match: { any } })) } }),
      });
      return result.points.map((point) => {
        const payload = point.payload as unknown as Payload;
        return {
          id: payload.lz_id,
          score: point.score,
          text: payload.text,
          metadata: payload.metadata,
        };
      });
    });
  }

  async delete(index: string, ids: readonly string[]): Promise<void> {
    return vectorStoreCall("qdrant", "delete", index, async () => {
      if (ids.length === 0) return;
      const collection = this.collection(index);
      if (!(await this.exists(collection))) return;
      await this.client.delete(collection, { wait: true, points: ids.map(pointId) });
    });
  }

  async deleteIndex(index: string): Promise<void> {
    return vectorStoreCall("qdrant", "deleteIndex", index, async () => {
      const collection = this.collection(index);
      if (!(await this.exists(collection))) return;
      await this.client.deleteCollection(collection);
    });
  }

  /**
   * The collection for an index. A name Qdrant takes is used as it is; any other, such as one with
   * `/` or `:`, gets a readable part and a hash of the whole name.
   */
  private collection(index: string): string {
    return vectorIndexName(index, { prefix: this.prefix, keep: COLLECTION_NAME, maxLength: 255 });
  }

  private async exists(collection: string): Promise<boolean> {
    return (await this.client.collectionExists(collection)).exists;
  }

  /** The collection's vector size, or `undefined` when it does not exist. */
  private async dimensionOf(collection: string): Promise<number | undefined> {
    try {
      const info = await this.client.getCollection(collection);
      const vectors = info.config.params.vectors as { size?: number } | undefined;
      return vectors?.size;
    } catch (error) {
      if (statusOf(error) === 404) return undefined;
      throw error;
    }
  }

  /**
   * Creates the collection when it is missing. Two stores creating it at once both succeed: the
   * loser re-reads the dimension the winner set and checks against it.
   */
  private async ensureCollection(
    collection: string,
    index: string,
    sample: readonly number[],
  ): Promise<void> {
    if (await this.exists(collection)) return;
    try {
      await this.client.createCollection(collection, {
        vectors: { size: sample.length, distance: "Cosine" },
      });
    } catch (error) {
      if (statusOf(error) !== 409) throw error;
      const winner = await this.dimensionOf(collection);
      if (winner !== undefined) checkVectorDimension(index, winner, sample);
    }
    await this.client.createPayloadIndex(collection, {
      field_name: PAIRS_FIELD,
      field_schema: "keyword",
      wait: true,
    });
  }
}
