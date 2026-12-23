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
  vectorFilterPairs,
  vectorMetadataPairs,
} from "loopzero-sdk";

import { RedisConnection, type RedisConnectionOptions } from "./connection.js";
import { RedisStorageError } from "./errors.js";

/** Options for {@link RedisVectorStore}. @public */
export type RedisVectorStoreOptions = RedisConnectionOptions;

type RecordMetadata = Readonly<Record<string, VectorMetadataValue>>;

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * A metadata pair as a tag: the hex of its SHA-256. Tags of hex need no escaping in a query, and a
 * collision needs two pairs that share 128 bits of a hash.
 */
function pairTag(pair: string): string {
  return sha256(pair).slice(0, 32);
}

/**
 * The vector at unit length, as 32-bit floats. Cosine similarity does not change, and Valkey Search
 * needs it: on the filtered path of a KNN query it scores the vectors as given, so a longer query
 * read as a higher similarity (#205). A zero vector has no direction and is sent as is.
 */
function vectorBlob(vector: readonly number[]): Buffer {
  const length = Math.hypot(...vector);
  const unit = length === 0 ? vector : vector.map((value) => value / length);
  return Buffer.from(new Float32Array(unit).buffer);
}

/** Every glob character escaped, so a key prefix matches only itself in `SCAN MATCH`. */
function globLiteral(value: string): string {
  return value.replace(/[*?[\]\\]/g, "\\$&");
}

function isUnknownIndex(error: unknown): boolean {
  const cause = error instanceof RedisStorageError ? error.cause : error;
  return cause instanceof Error && /unknown index|no such index|not found/i.test(cause.message);
}

function isExistingIndex(error: unknown): boolean {
  const cause = error instanceof RedisStorageError ? error.cause : error;
  return cause instanceof Error && /already exists/i.test(cause.message);
}

/** A RESP3 map, as a plain object or a `Map` depending on the client's type mapping. */
function entriesOf(value: unknown): [string, unknown][] {
  if (value instanceof Map) return [...value.entries()].map(([k, v]) => [String(k), v]);
  if (typeof value === "object" && value !== null) return Object.entries(value);
  return [];
}

/** `[field, value, field, value, ...]` as a map. */
function pairsToMap(entry: unknown): Map<string, string> {
  const fields = new Map<string, string>();
  if (!Array.isArray(entry)) return fields;
  for (let j = 0; j + 1 < entry.length; j += 2) fields.set(String(entry[j]), String(entry[j + 1]));
  return fields;
}

/**
 * The returned fields of each document `FT.SEARCH` found, in its order. RESP2 answers
 * `[total, key, [field, value, ...], ...]`; RESP3 answers a map whose `results` hold
 * `extra_attributes`.
 */
function searchDocuments(reply: unknown): Map<string, string>[] {
  if (Array.isArray(reply)) {
    const documents: Map<string, string>[] = [];
    for (let i = 2; i < reply.length; i += 2) documents.push(pairsToMap(reply[i]));
    return documents;
  }
  const results = entriesOf(reply).find(([key]) => key === "results")?.[1];
  if (!Array.isArray(results)) {
    throw new TypeError(`FT.SEARCH answered in a shape this store does not read: ${String(reply)}`);
  }
  return results.map((result) => {
    const attributes = entriesOf(result).find(([key]) => key === "extra_attributes")?.[1];
    return new Map(entriesOf(attributes).map(([k, v]) => [k, String(v)]));
  });
}

/**
 * A `VectorStore` on the Redis query engine (Redis 8, Redis Stack) or Valkey Search. Each index is
 * a search index over hashes, with an HNSW vector field on cosine distance and a tag field for the
 * metadata filters, created on the first upsert with the first vector's dimension.
 *
 * ```ts
 * const store = new RedisVectorStore({ url: "redis://localhost:6379" });
 * await store.upsert("docs", [{ id: "a", vector: [0.1, 0.9], text: "..." }]);
 * ```
 *
 * Vectors are kept as 32-bit floats at unit length. The engine reports cosine distance; the store returns
 * `1 - distance`, the cosine similarity. Filters run before the nearest-neighbour search, so a
 * filtered query still returns up to `limit` matches.
 *
 * @public
 */
export class RedisVectorStore implements VectorStore {
  private readonly connection: RedisConnection;
  /** Indexes this store has created or seen created, so `FT.CREATE` runs once per index. */
  private readonly created = new Set<string>();

  constructor(options: RedisVectorStoreOptions) {
    this.connection = new RedisConnection("RedisVectorStore", options);
  }

  async upsert(index: string, records: readonly VectorRecord[]): Promise<void> {
    const batch = lastRecordPerId(records);
    const first = batch[0];
    if (first === undefined) return;
    // The whole batch is checked before the index records a dimension, so a rejected first batch
    // leaves the index as if it never ran. An index that has a dimension is checked against it
    // first, so a zero vector of the wrong length is a dimension mismatch here as in every store.
    const expected = (await this.dimension(index)) ?? first.vector.length;
    for (const { vector } of batch) checkVectorDimension(index, expected, vector);
    const dimension = await this.claimDimension(index, first.vector.length);
    // Another writer may have recorded a different dimension between the read and the claim.
    if (dimension !== expected) {
      for (const { vector } of batch) checkVectorDimension(index, dimension, vector);
    }
    await this.ensureIndex(index, dimension);
    await Promise.all(
      batch.map((record) =>
        this.connection.send(
          "upsert",
          [
            "HSET",
            this.docKey(index, record.id),
            "vector",
            vectorBlob(record.vector),
            "lz_id",
            record.id,
            "text",
            record.text,
            "lz_metadata",
            JSON.stringify(record.metadata ?? {}),
            "lz_pairs",
            vectorMetadataPairs(record.metadata).map(pairTag).join(","),
          ],
          index,
        ),
      ),
    );
  }

  async query(index: string, query: VectorQuery): Promise<VectorMatch[]> {
    const conditions = vectorFilterPairs(query.filter);
    if (conditions === undefined) return [];
    const dimension = await this.dimension(index);
    if (dimension === undefined) return [];
    checkVectorDimension(index, dimension, query.vector);
    await this.ensureIndex(index, dimension);
    const limit = query.limit ?? DEFAULT_VECTOR_QUERY_LIMIT;
    const filter =
      conditions.length === 0
        ? "*"
        : `(${conditions.map((any) => `@lz_pairs:{${any.map(pairTag).join(" | ")}}`).join(" ")})`;
    const reply = await this.connection.send<unknown>(
      "query",
      [
        "FT.SEARCH",
        this.indexName(index),
        `${filter}=>[KNN ${limit} @vector $blob AS lz_distance]`,
        "PARAMS",
        "2",
        "blob",
        vectorBlob(query.vector),
        "RETURN",
        "4",
        "lz_id",
        "text",
        "lz_metadata",
        "lz_distance",
        "LIMIT",
        "0",
        String(limit),
        "DIALECT",
        "2",
      ],
      index,
    );
    // Sorted here as well: Valkey Search takes no SORTBY, and a KNN query's order is not part of
    // the command's documented reply on every engine.
    return searchDocuments(reply)
      .sort((a, b) => Number(a.get("lz_distance") ?? 1) - Number(b.get("lz_distance") ?? 1))
      .map((fields) => ({
        id: fields.get("lz_id") ?? "",
        score: cosineFrom.distance(Number(fields.get("lz_distance") ?? 1)),
        text: fields.get("text") ?? "",
        metadata: JSON.parse(fields.get("lz_metadata") ?? "{}") as RecordMetadata,
      }));
  }

  async delete(index: string, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.connection.send(
      "delete",
      ["DEL", ...ids.map((id) => this.docKey(index, id))],
      index,
    );
  }

  async deleteIndex(index: string): Promise<void> {
    this.created.delete(index);
    try {
      await this.connection.send("deleteIndex", ["FT.DROPINDEX", this.indexName(index)], index);
    } catch (error) {
      if (!isUnknownIndex(error)) throw error;
    }
    let cursor = "0";
    const match = `${globLiteral(this.docPrefix(index))}*`;
    do {
      const [next, keys] = await this.connection.send<[string, string[]]>(
        "deleteIndex",
        ["SCAN", cursor, "MATCH", match, "COUNT", "500"],
        index,
      );
      if (keys.length > 0) await this.connection.send("deleteIndex", ["DEL", ...keys], index);
      cursor = next;
    } while (cursor !== "0");
    await this.connection.send("deleteIndex", ["DEL", this.metaKey(index)], index);
  }

  /** Close the client the store created. A client passed in `client` stays open. */
  dispose(): Promise<void> {
    return this.connection.close();
  }

  private async dimension(index: string): Promise<number | undefined> {
    const stored = await this.connection.send<string | null>(
      "query",
      ["GET", this.metaKey(index)],
      index,
    );
    return stored === null ? undefined : Number(stored);
  }

  /** The index's dimension: the one recorded, or `proposed` when this call records it first. */
  private async claimDimension(index: string, proposed: number): Promise<number> {
    const set = await this.connection.send<string | null>(
      "upsert",
      ["SET", this.metaKey(index), String(proposed), "NX", "GET"],
      index,
    );
    return set === null ? proposed : Number(set);
  }

  private async ensureIndex(index: string, dimension: number): Promise<void> {
    if (this.created.has(index)) return;
    try {
      await this.connection.send(
        "upsert",
        [
          "FT.CREATE",
          this.indexName(index),
          "ON",
          "HASH",
          "PREFIX",
          "1",
          this.docPrefix(index),
          "SCHEMA",
          "vector",
          "VECTOR",
          "HNSW",
          "6",
          "TYPE",
          "FLOAT32",
          "DIM",
          String(dimension),
          "DISTANCE_METRIC",
          "COSINE",
          "lz_pairs",
          "TAG",
        ],
        index,
      );
    } catch (error) {
      if (!isExistingIndex(error)) throw error;
    }
    this.created.add(index);
  }

  /** The index name hashed, so two indexes never share a key prefix (`a` and `a:b`). */
  private hashed(index: string): string {
    return sha256(index).slice(0, 32);
  }

  private indexName(index: string): string {
    return `${this.connection.keyPrefix}vector:idx:${this.hashed(index)}`;
  }

  private docPrefix(index: string): string {
    return `${this.connection.keyPrefix}vector:doc:${this.hashed(index)}:`;
  }

  private docKey(index: string, id: string): string {
    return `${this.docPrefix(index)}${id}`;
  }

  private metaKey(index: string): string {
    return `${this.connection.keyPrefix}vector:dim:${this.hashed(index)}`;
  }
}
