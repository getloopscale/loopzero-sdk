import {
  type ExpiringLeaseBackend,
  ExpiringLeases,
  type ExpiringLeasesOptions,
  type ForkRecordsOptions,
  type ForkRecordsResult,
  SessionForkError,
  type SessionRecord,
  type SessionStore,
  selectForkedRecords,
} from "loopzero-sdk";
import type { Collection, Document } from "mongodb";

import { MongoConnection, type MongoConnectionOptions } from "./connection.js";
import { isDuplicateKey, MongoStorageError } from "./errors.js";

/** Options for {@link MongoSessionStore}. @public */
export interface MongoSessionStoreOptions extends MongoConnectionOptions {
  /** How the single-writer lease expires and renews. Default 30 s, renewed every 10 s. */
  readonly lease?: ExpiringLeasesOptions;
}

interface BatchDocument {
  agentId: string;
  seq: number;
  /** The appended records, each as its own JSON text, so they read back exactly as written. */
  records: string[];
}

const BATCHES = "session_batches";
const HEADS = "session_heads";
const OWNERS = "session_owners";
const LEASES = "session_leases";

async function indexBatches(collection: Collection<Document>): Promise<void> {
  await collection.createIndex({ agentId: 1, seq: 1 }, { unique: true });
}

/**
 * A {@link SessionStore} that keeps the native session records in MongoDB. Pass it as
 * `local.sessionStore`.
 *
 * Each append is one document holding the batch, numbered by a per-agent counter, so a batch lands
 * whole or not at all, two hosts appending to one agent never interleave inside a batch, and no
 * transaction or replica set is needed. Records are kept as their JSON text and come back exactly
 * as appended. A read that cannot reach the server rejects with {@link MongoStorageError} instead
 * of returning `[]`. A batch is one document, so it has MongoDB's 16 MiB document limit.
 *
 * The single-writer lease is a document whose expiry the holder renews, compared with the server's
 * clock. A second store asking for a held agent gets `SessionBusyError`; a holder that dies stops
 * renewing, and the lease ends when the expiry passes.
 *
 * Collections (after `collectionPrefix`): `session_batches`, `session_heads`, `session_owners`,
 * `session_leases`.
 *
 * @public
 */
export class MongoSessionStore implements SessionStore {
  private readonly connection: MongoConnection;
  private readonly leases: ExpiringLeases;

  constructor(options: MongoSessionStoreOptions) {
    this.connection = new MongoConnection("MongoSessionStore", options);
    const backend: ExpiringLeaseBackend = {
      claim: (agentId, token, ttlMs) =>
        this.connection.run("acquire", LEASES, agentId, async (leases) => {
          // One atomic update: the token changes only when there was no lease or it expired by the
          // server's clock. The lease is ours when the document afterwards carries our token.
          const after = await leases.findOneAndUpdate(
            { _id: agentId as never },
            [
              {
                $set: {
                  lz_take: {
                    $or: [
                      { $eq: [{ $type: "$expiresAt" }, "missing"] },
                      { $lte: ["$expiresAt", "$$NOW"] },
                    ],
                  },
                },
              },
              {
                $set: {
                  token: { $cond: ["$lz_take", token, "$token"] },
                  expiresAt: { $cond: ["$lz_take", { $add: ["$$NOW", ttlMs] }, "$expiresAt"] },
                },
              },
              { $unset: "lz_take" },
            ],
            { upsert: true, returnDocument: "after" },
          );
          return (after as { token?: string } | null)?.token === token;
        }),
      renew: (agentId, token, ttlMs) =>
        this.connection.run("acquire", LEASES, agentId, async (leases) => {
          const result = await leases.updateOne({ _id: agentId as never, token }, [
            { $set: { expiresAt: { $add: ["$$NOW", ttlMs] } } },
          ]);
          return result.matchedCount === 1;
        }),
      drop: (agentId, token) =>
        this.connection.run("release", LEASES, agentId, async (leases) => {
          await leases.deleteOne({ _id: agentId as never, token });
        }),
    };
    this.leases = new ExpiringLeases(
      `mongodb:${options.database ?? "loopzero"}`,
      backend,
      options.lease,
    );
  }

  async readRecords(agentId: string): Promise<SessionRecord[]> {
    const batches = await this.connection.run(
      "readRecords",
      BATCHES,
      agentId,
      (collection) =>
        collection
          .find({ agentId }, { projection: { _id: 0, records: 1 } })
          .sort({ seq: 1 })
          .toArray(),
      indexBatches,
    );
    return batches.flatMap((batch) =>
      (batch as unknown as BatchDocument).records.map((row) => JSON.parse(row) as SessionRecord),
    );
  }

  async appendRecords(agentId: string, records: readonly SessionRecord[]): Promise<void> {
    if (records.length === 0) return;
    const seq = await this.nextSeq("appendRecords", agentId);
    await this.insertBatch("appendRecords", agentId, seq, records);
  }

  async readOwner(agentId: string): Promise<string | undefined> {
    const owner = await this.connection.run("readOwner", OWNERS, agentId, (owners) =>
      owners.findOne({ _id: agentId as never }),
    );
    return (owner as { ownerId?: string } | null)?.ownerId;
  }

  async writeOwner(agentId: string, ownerId: string): Promise<void> {
    await this.connection.run("writeOwner", OWNERS, agentId, (owners) =>
      owners.updateOne({ _id: agentId as never }, { $set: { ownerId } }, { upsert: true }),
    );
  }

  /**
   * Copy `sourceAgentId`'s records, or the part `options` selects, into `targetAgentId`, which must
   * never have been written. The fork creates the target's counter with an insert that fails when
   * the counter exists, so an append to the target can only land after the copy; the source is
   * only read.
   */
  async forkRecords(
    sourceAgentId: string,
    targetAgentId: string,
    options?: ForkRecordsOptions,
  ): Promise<ForkRecordsResult> {
    if (sourceAgentId === targetAgentId) {
      throw new SessionForkError(
        `forkRecords: source and target are both "${sourceAgentId}"; a fork writes a new session`,
        "session_fork_same_session",
      );
    }
    const selected = selectForkedRecords(await this.readRecords(sourceAgentId), options);
    if (selected.length === 0) {
      if ((await this.readRecords(targetAgentId)).length > 0) this.targetExists(targetAgentId);
      return { copied: 0 };
    }
    const claimed = await this.connection.run(
      "forkRecords",
      HEADS,
      targetAgentId,
      async (heads) => {
        try {
          await heads.insertOne({ _id: targetAgentId as never, seq: 1 });
          return true;
        } catch (error) {
          if (isDuplicateKey(error)) return false;
          throw error;
        }
      },
    );
    if (!claimed) this.targetExists(targetAgentId);
    await this.insertBatch("forkRecords", targetAgentId, 1, selected);
    return { copied: selected.length };
  }

  /** Take the single-writer lease on `agentId`; `SessionBusyError` when another store holds it. */
  acquire(agentId: string): Promise<void> {
    return this.leases.acquire(agentId);
  }

  /** Give up the lease on `agentId`; rejects when it expired while held. */
  async release(agentId: string): Promise<void> {
    try {
      await this.leases.release(agentId);
    } catch (error) {
      if (error instanceof MongoStorageError) throw error;
      throw new MongoStorageError("release", error, agentId);
    }
  }

  /** Release every lease this store holds and close the client it created. */
  async dispose(): Promise<void> {
    try {
      await this.leases.releaseAll();
    } finally {
      await this.connection.close();
    }
  }

  private targetExists(targetAgentId: string): never {
    throw new SessionForkError(
      `forkRecords: target session "${targetAgentId}" already has records; fork into a new id`,
      "session_fork_target_exists",
    );
  }

  private async nextSeq(operation: "appendRecords", agentId: string): Promise<number> {
    const head = await this.connection.run(operation, HEADS, agentId, (heads) =>
      heads.findOneAndUpdate(
        { _id: agentId as never },
        { $inc: { seq: 1 } },
        { upsert: true, returnDocument: "after" },
      ),
    );
    return (head as { seq: number } | null)?.seq ?? 1;
  }

  private async insertBatch(
    operation: "appendRecords" | "forkRecords",
    agentId: string,
    seq: number,
    records: readonly SessionRecord[],
  ): Promise<void> {
    const batch: BatchDocument = { agentId, seq, records: records.map((r) => JSON.stringify(r)) };
    await this.connection.run(
      operation,
      BATCHES,
      agentId,
      (collection) => collection.insertOne(batch),
      indexBatches,
    );
  }
}
