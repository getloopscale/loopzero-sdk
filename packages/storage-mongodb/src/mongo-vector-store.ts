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
  vectorMetadataPairs,
} from "loopzero-sdk";
import type { Collection, Document } from "mongodb";

import { MongoConnection, type MongoConnectionOptions } from "./connection.js";
import { isDuplicateKey } from "./errors.js";

/** Options for {@link MongoVectorStore}. @public */
export type MongoVectorStoreOptions = MongoConnectionOptions;

type RecordMetadata = Readonly<Record<string, VectorMetadataValue>>;

const VECTORS = "vectors";
const INDEXES = "vector_indexes";

async function indexVectors(collection: Collection<Document>): Promise<void> {
  await collection.createIndex({ index: 1, recordId: 1 }, { unique: true });
  await collection.createIndex({ index: 1, lz_pairs: 1 });
}

function norm(vector: readonly number[]): number {
  return Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
}

/**
 * A `VectorStore` over MongoDB, with exact cosine search computed by the server. Records of every index
 * live in one collection; a query filters by index and metadata through an index, then computes
 * the cosine of each remaining record on the server and keeps the closest.
 *
 * ```ts
 * const store = new MongoVectorStore({ url: "mongodb://localhost:27017" });
 * await store.upsert("docs", [{ id: "a", vector: [0.1, 0.9], text: "..." }]);
 * ```
 *
 * The search is exact and sees every write as soon as the upsert resolves. It reads every record
 * the filter keeps, so it suits indexes up to the hundreds of thousands of records; past that, an
 * approximate index (Atlas Vector Search, or one of the vector packages) answers faster.
 *
 * @public
 */
export class MongoVectorStore implements VectorStore {
  private readonly connection: MongoConnection;

  constructor(options: MongoVectorStoreOptions) {
    this.connection = new MongoConnection("MongoVectorStore", options);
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
    await this.connection.run(
      "upsert",
      VECTORS,
      index,
      (collection) =>
        collection.bulkWrite(
          batch.map((record) => ({
            replaceOne: {
              filter: { index, recordId: record.id },
              replacement: {
                index,
                recordId: record.id,
                vector: [...record.vector],
                norm: norm(record.vector),
                text: record.text,
                metadata: JSON.stringify(record.metadata ?? {}),
                lz_pairs: vectorMetadataPairs(record.metadata),
              },
              upsert: true,
            },
          })),
          { ordered: false },
        ),
      indexVectors,
    );
  }

  async query(index: string, query: VectorQuery): Promise<VectorMatch[]> {
    const conditions = vectorFilterPairs(query.filter);
    if (conditions === undefined) return [];
    const dimension = await this.dimension(index);
    if (dimension === undefined) return [];
    checkVectorDimension(index, dimension, query.vector);
    const queryNorm = norm(query.vector);
    const match: Document = { index };
    if (conditions.length > 0) match.$and = conditions.map((any) => ({ lz_pairs: { $in: any } }));
    const rows = await this.connection.run(
      "query",
      VECTORS,
      index,
      (collection) =>
        collection
          .aggregate([
            { $match: match },
            {
              $project: {
                _id: 0,
                recordId: 1,
                text: 1,
                metadata: 1,
                score: {
                  $cond: [
                    { $or: [{ $eq: ["$norm", 0] }, { $eq: [queryNorm, 0] }] },
                    0,
                    {
                      $divide: [
                        {
                          $reduce: {
                            input: { $zip: { inputs: ["$vector", [...query.vector]] } },
                            initialValue: 0,
                            in: {
                              $add: [
                                "$$value",
                                {
                                  $multiply: [
                                    { $arrayElemAt: ["$$this", 0] },
                                    { $arrayElemAt: ["$$this", 1] },
                                  ],
                                },
                              ],
                            },
                          },
                        },
                        { $multiply: ["$norm", queryNorm] },
                      ],
                    },
                  ],
                },
              },
            },
            { $sort: { score: -1, recordId: 1 } },
            { $limit: query.limit ?? DEFAULT_VECTOR_QUERY_LIMIT },
          ])
          .toArray(),
      indexVectors,
    );
    return rows.map((row) => ({
      id: String(row.recordId),
      score: Number(row.score),
      text: String(row.text),
      metadata: JSON.parse(String(row.metadata)) as RecordMetadata,
    }));
  }

  async delete(index: string, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.connection.run("delete", VECTORS, index, (collection) =>
      collection.deleteMany({ index, recordId: { $in: [...ids] } }),
    );
  }

  async deleteIndex(index: string): Promise<void> {
    await this.connection.run("deleteIndex", VECTORS, index, (collection) =>
      collection.deleteMany({ index }),
    );
    await this.connection.run("deleteIndex", INDEXES, index, (indexes) =>
      indexes.deleteOne({ _id: index as never }),
    );
  }

  /** Close the client the store created. A client passed in `client` stays open. */
  dispose(): Promise<void> {
    return this.connection.close();
  }

  private async dimension(index: string): Promise<number | undefined> {
    const stored = await this.connection.run("query", INDEXES, index, (indexes) =>
      indexes.findOne({ _id: index as never }),
    );
    return (stored as { dimension?: number } | null)?.dimension;
  }

  /** The index's dimension: the one recorded, or `proposed` when this call records it first. */
  private async claimDimension(index: string, proposed: number): Promise<number> {
    return this.connection.run("upsert", INDEXES, index, async (indexes) => {
      try {
        await indexes.insertOne({ _id: index as never, dimension: proposed });
        return proposed;
      } catch (error) {
        if (!isDuplicateKey(error)) throw error;
        const stored = await indexes.findOne({ _id: index as never });
        return (stored as { dimension: number } | null)?.dimension ?? proposed;
      }
    });
  }
}
