/**
 * `loopzero-vector-chroma`: a `VectorStore` for `loopzero-sdk` whose indexes are Chroma
 * collections.
 *
 * @public
 */
import {
  ChromaClient,
  type ChromaClientArgs,
  ChromaConnectionError,
  ChromaNotFoundError,
  type Collection,
  type Where,
} from "chromadb";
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
  vectorFilterPairs,
  vectorIndexName,
  vectorMetadataPairs,
  vectorStoreCall,
} from "loopzero-sdk";

/** The Chroma client reports a server it cannot reach as `ChromaConnectionError`. */
function isChromaConnectionFailure(error: unknown): boolean {
  return error instanceof ChromaConnectionError;
}

/** What Chroma takes as a collection name, apart from the lengths. */
const COLLECTION_NAME =
  /^(?!.*\.\.)(?!\d+\.\d+\.\d+\.\d+$)[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;

/** Options for {@link ChromaVectorStore}. @public */
export interface ChromaVectorStoreOptions {
  /** A client you configured. Give this or `clientArgs`, not both. */
  readonly client?: ChromaClient;
  /** Arguments for a client the store creates, such as `{ host, port, ssl }`. */
  readonly clientArgs?: Partial<ChromaClientArgs>;
  /** Put before every index name to make the collection name, such as `"agent-"`. Default none. */
  readonly collectionPrefix?: string;
}

const METADATA_FIELD = "lz_metadata";
const PAIRS_FIELD = "lz_pairs";
const DIMENSION_FIELD = "lz_dimension";

type RecordMetadata = Readonly<Record<string, VectorMetadataValue>>;

/** One `$contains` per wanted pair, joined with `$or`; Chroma refuses `$or` and `$and` of one. */
function anyOf(pairs: readonly string[]): Where {
  const clauses = pairs.map((pair): Where => ({ [PAIRS_FIELD]: { $contains: pair } }));
  return clauses.length === 1 ? (clauses[0] as Where) : { $or: clauses };
}

function whereOf(conditions: readonly string[][]): Where | undefined {
  if (conditions.length === 0) return undefined;
  const clauses = conditions.map(anyOf);
  return clauses.length === 1 ? clauses[0] : { $and: clauses };
}

/**
 * A `VectorStore` over Chroma. Each index is a collection with cosine distance; the first upsert
 * creates it and records the first vector's dimension in the collection's metadata.
 *
 * ```ts
 * const store = new ChromaVectorStore({ clientArgs: { host: "localhost", port: 8000 } });
 * await store.upsert("docs", [{ id: "a", vector: [0.1, 0.9], text: "..." }]);
 * ```
 *
 * Chroma reports cosine distance; the store returns `1 - distance`, the cosine similarity.
 *
 * @public
 */
export class ChromaVectorStore implements VectorStore {
  private readonly client: ChromaClient;
  private readonly prefix: string;

  constructor(options: ChromaVectorStoreOptions = {}) {
    if (options.client !== undefined && options.clientArgs !== undefined) {
      throw new TypeError("ChromaVectorStore: give `client` or `clientArgs`, not both");
    }
    this.client = options.client ?? new ChromaClient(options.clientArgs);
    this.prefix = options.collectionPrefix ?? "";
  }

  async upsert(index: string, records: readonly VectorRecord[]): Promise<void> {
    return vectorStoreCall(
      "chroma",
      "upsert",
      index,
      async () => {
        const batch = lastRecordPerId(records);
        const first = batch[0];
        if (first === undefined) return;
        const existing = await this.collection(index);
        const dimension = existing === undefined ? first.vector.length : dimensionOf(existing);
        for (const { vector } of batch) checkVectorDimension(index, dimension, vector);
        const collection =
          existing ??
          (await this.client.getOrCreateCollection({
            name: this.name(index),
            configuration: { hnsw: { space: "cosine" } },
            metadata: { [DIMENSION_FIELD]: dimension },
            embeddingFunction: null,
          }));
        // A collection another store created first carries its own dimension.
        for (const { vector } of batch)
          checkVectorDimension(index, dimensionOf(collection), vector);
        await collection.upsert({
          ids: batch.map((r) => r.id),
          embeddings: batch.map((r) => [...r.vector]),
          documents: batch.map((r) => r.text),
          metadatas: batch.map((r) => ({
            [METADATA_FIELD]: JSON.stringify(r.metadata ?? {}),
            // Never empty: Chroma refuses an empty list as a metadata value.
            [PAIRS_FIELD]: ["", ...vectorMetadataPairs(r.metadata)],
          })),
        });
      },
      isChromaConnectionFailure,
    );
  }

  async query(index: string, query: VectorQuery): Promise<VectorMatch[]> {
    return vectorStoreCall(
      "chroma",
      "query",
      index,
      async () => {
        const conditions = vectorFilterPairs(query.filter);
        if (conditions === undefined) return [];
        const collection = await this.collection(index);
        if (collection === undefined) return [];
        checkVectorDimension(index, dimensionOf(collection), query.vector);
        const where = whereOf(conditions);
        const result = await collection.query({
          queryEmbeddings: [[...query.vector]],
          nResults: query.limit ?? DEFAULT_VECTOR_QUERY_LIMIT,
          include: ["documents", "metadatas", "distances"],
          ...(where === undefined ? {} : { where }),
        });
        const ids = result.ids[0] ?? [];
        return ids.map((id, position) => ({
          id,
          score: cosineFrom.distance(result.distances[0]?.[position] ?? 1),
          text: result.documents[0]?.[position] ?? "",
          metadata: JSON.parse(
            String(result.metadatas[0]?.[position]?.[METADATA_FIELD] ?? "{}"),
          ) as RecordMetadata,
        }));
      },
      isChromaConnectionFailure,
    );
  }

  async delete(index: string, ids: readonly string[]): Promise<void> {
    return vectorStoreCall(
      "chroma",
      "delete",
      index,
      async () => {
        if (ids.length === 0) return;
        const collection = await this.collection(index);
        await collection?.delete({ ids: [...ids] });
      },
      isChromaConnectionFailure,
    );
  }

  async deleteIndex(index: string): Promise<void> {
    return vectorStoreCall(
      "chroma",
      "deleteIndex",
      index,
      async () => {
        try {
          await this.client.deleteCollection({ name: this.name(index) });
        } catch (error) {
          if (!(error instanceof ChromaNotFoundError)) throw error;
        }
      },
      isChromaConnectionFailure,
    );
  }

  /**
   * The collection for an index. A name Chroma takes (3 to 512 of `A-Za-z0-9._-`, starting and ending
   * with a letter or digit, no `..`) is used as it is; any other gets a readable part and a hash of
   * the whole name.
   */
  private name(index: string): string {
    return vectorIndexName(index, {
      prefix: this.prefix,
      keep: COLLECTION_NAME,
      minLength: 3,
      maxLength: 512,
    });
  }

  /** The collection, or `undefined` when it does not exist. */
  private async collection(index: string): Promise<Collection | undefined> {
    try {
      return await this.client.getCollection({
        name: this.name(index),
        embeddingFunction: undefined,
      });
    } catch (error) {
      if (error instanceof ChromaNotFoundError) return undefined;
      throw error;
    }
  }
}

function dimensionOf(collection: Collection): number {
  const dimension = Number(collection.metadata?.[DIMENSION_FIELD]);
  if (!Number.isInteger(dimension) || dimension <= 0) {
    throw new Error(
      `Chroma collection ${collection.name} has no ${DIMENSION_FIELD} in its metadata; it was not created by ChromaVectorStore`,
    );
  }
  return dimension;
}
