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

import { RedisConnection, type RedisConnectionOptions } from "./connection.js";
import { RedisStorageError } from "./errors.js";

/** Options for {@link RedisSessionStore}. @public */
export interface RedisSessionStoreOptions extends RedisConnectionOptions {
  /** How the single-writer lease expires and renews. Default 30 s, renewed every 10 s. */
  readonly lease?: ExpiringLeasesOptions;
}

/** Appends to an empty list only, in one atomic step; -1 when the list already has records. */
const FORK_SCRIPT = `
if redis.call('EXISTS', KEYS[1]) == 1 then return -1 end
for i = 1, #ARGV, 1000 do
  redis.call('RPUSH', KEYS[1], unpack(ARGV, i, math.min(i + 999, #ARGV)))
end
return #ARGV`;

const RENEW_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) end
return 0`;

const DROP_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0`;

/**
 * A {@link SessionStore} that keeps the native session records in Redis or Valkey. Pass it as
 * `local.sessionStore`.
 *
 * Each agent's records are a list of their JSON, so they come back exactly as appended and in
 * append order. An append is one `RPUSH`, so a batch lands whole or not at all, and two hosts
 * appending to one agent never interleave inside a batch. A read that cannot reach the server
 * rejects with {@link RedisStorageError} instead of returning `[]`.
 *
 * The single-writer lease is a key with an expiry that the holder renews. A second store asking for
 * a held agent gets `SessionBusyError`; a holder that dies stops renewing, and the lease ends when
 * the expiry passes.
 *
 * Keys: `<keyPrefix>session:records:<agentId>`, `...session:owner:<agentId>` and
 * `...session:lease:<agentId>`.
 *
 * @public
 */
export class RedisSessionStore implements SessionStore {
  private readonly connection: RedisConnection;
  private readonly leases: ExpiringLeases;

  constructor(options: RedisSessionStoreOptions) {
    this.connection = new RedisConnection("RedisSessionStore", options);
    const backend: ExpiringLeaseBackend = {
      claim: async (agentId, token, ttlMs) =>
        (await this.connection.send<string | null>(
          "acquire",
          ["SET", this.key("lease", agentId), token, "NX", "PX", String(ttlMs)],
          agentId,
        )) === "OK",
      renew: async (agentId, token, ttlMs) =>
        (await this.connection.send<number>(
          "acquire",
          ["EVAL", RENEW_SCRIPT, "1", this.key("lease", agentId), token, String(ttlMs)],
          agentId,
        )) === 1,
      drop: async (agentId, token) => {
        await this.connection.send(
          "release",
          ["EVAL", DROP_SCRIPT, "1", this.key("lease", agentId), token],
          agentId,
        );
      },
    };
    this.leases = new ExpiringLeases(`redis:${this.connection.keyPrefix}`, backend, options.lease);
  }

  async readRecords(agentId: string): Promise<SessionRecord[]> {
    const rows = await this.connection.send<string[]>(
      "readRecords",
      ["LRANGE", this.key("records", agentId), "0", "-1"],
      agentId,
    );
    return rows.map((row) => JSON.parse(row) as SessionRecord);
  }

  async appendRecords(agentId: string, records: readonly SessionRecord[]): Promise<void> {
    if (records.length === 0) return;
    await this.connection.send(
      "appendRecords",
      ["RPUSH", this.key("records", agentId), ...records.map((r) => JSON.stringify(r))],
      agentId,
    );
  }

  async readOwner(agentId: string): Promise<string | undefined> {
    const owner = await this.connection.send<string | null>(
      "readOwner",
      ["GET", this.key("owner", agentId)],
      agentId,
    );
    return owner ?? undefined;
  }

  async writeOwner(agentId: string, ownerId: string): Promise<void> {
    await this.connection.send("writeOwner", ["SET", this.key("owner", agentId), ownerId], agentId);
  }

  /**
   * Copy `sourceAgentId`'s records, or the part `options` selects, into `targetAgentId`, which must
   * have none. The copy is one script that checks the target is empty and appends, so no append to
   * the target lands between the check and the copy; the source is only read.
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
    const copied = await this.connection.send<number>(
      "forkRecords",
      [
        "EVAL",
        FORK_SCRIPT,
        "1",
        this.key("records", targetAgentId),
        ...selected.map((r) => JSON.stringify(r)),
      ],
      targetAgentId,
    );
    if (copied === -1) {
      throw new SessionForkError(
        `forkRecords: target session "${targetAgentId}" already has records; fork into a new id`,
        "session_fork_target_exists",
      );
    }
    return { copied };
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
      if (error instanceof RedisStorageError) throw error;
      throw new RedisStorageError("release", error, agentId);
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

  private key(kind: "records" | "owner" | "lease", agentId: string): string {
    return `${this.connection.keyPrefix}session:${kind}:${agentId}`;
  }
}
