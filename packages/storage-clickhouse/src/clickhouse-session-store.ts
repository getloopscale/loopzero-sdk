import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";

import {
  type ClickHouseClient,
  type ClickHouseClientConfigOptions,
  createClient,
} from "@clickhouse/client";
import type { SessionRecord, SessionStore } from "loopzero-sdk";

import { ClickHouseStorageError, type ClickHouseStorageOperation } from "./errors.js";

/** Options for {@link ClickHouseSessionStore}. @public */
export interface ClickHouseSessionStoreOptions {
  /** A client you created. The store never closes it. */
  readonly client?: ClickHouseClient;
  /** Configuration for a client the store creates and closes on `dispose`, such as `{ url }`. */
  readonly clientConfig?: ClickHouseClientConfigOptions;
  /** Put before every table name. Letters, digits and `_`. Default `"loopzero_"`. */
  readonly tablePrefix?: string;
}

const PREFIX = /^[A-Za-z0-9_]*$/;

/**
 * A {@link SessionStore} that keeps the native session records in a ClickHouse table. Pass it as
 * `local.sessionStore`.
 *
 * An append is one `INSERT` of the batch, stamped with the server's clock, so a batch lands whole
 * as one part, and batches read back in the order the server received them, whichever host wrote
 * them. Records are kept as their JSON text and come back exactly as appended. A read that cannot
 * reach the server rejects with {@link ClickHouseStorageError} instead of returning `[]`. The first
 * call creates the tables.
 *
 * ClickHouse has no conditional write and no lock, so this store offers neither the single-writer
 * lease nor `forkRecords`, which are optional in the contract. Run one writer per session, or pick
 * a store with a lease when several hosts may write the same session.
 *
 * @public
 */
export class ClickHouseSessionStore implements SessionStore {
  private readonly prefix: string;
  private readonly client: ClickHouseClient;
  private readonly ownsClient: boolean;
  private migrated: Promise<void> | undefined;

  constructor(options: ClickHouseSessionStoreOptions = {}) {
    if (options.client !== undefined && options.clientConfig !== undefined) {
      throw new TypeError("ClickHouseSessionStore: give `client` or `clientConfig`, not both");
    }
    this.prefix = options.tablePrefix ?? "loopzero_";
    if (!PREFIX.test(this.prefix)) {
      throw new TypeError(
        `ClickHouseSessionStore: tablePrefix ${JSON.stringify(this.prefix)} may hold only letters, digits and _`,
      );
    }
    this.ownsClient = options.client === undefined;
    this.client = options.client ?? createClient(options.clientConfig);
  }

  async readRecords(agentId: string): Promise<SessionRecord[]> {
    const rows = await this.select<{ record: string }>(
      "readRecords",
      `SELECT record FROM ${this.table("session_records")} WHERE agent_id = {agent:String} ` +
        "ORDER BY batch_at, batch_id, idx",
      agentId,
    );
    return rows.map((row) => JSON.parse(row.record) as SessionRecord);
  }

  async appendRecords(agentId: string, records: readonly SessionRecord[]): Promise<void> {
    if (records.length === 0) return;
    const batchId = randomUUID();
    await this.insert(
      "appendRecords",
      agentId,
      `INSERT INTO ${this.table("session_records")} (agent_id, batch_at, batch_id, idx, record) ` +
        "SELECT agent_id, now64(9), batch_id, idx, record " +
        "FROM input('agent_id String, batch_id String, idx UInt32, record String') FORMAT JSONEachRow",
      records.map((record, idx) => ({
        agent_id: agentId,
        batch_id: batchId,
        idx,
        record: JSON.stringify(record),
      })),
    );
  }

  async readOwner(agentId: string): Promise<string | undefined> {
    const rows = await this.select<{ owner_id: string }>(
      "readOwner",
      `SELECT argMax(owner_id, written_at) AS owner_id FROM ${this.table("session_owners")} ` +
        "WHERE agent_id = {agent:String} GROUP BY agent_id",
      agentId,
    );
    return rows[0]?.owner_id;
  }

  async writeOwner(agentId: string, ownerId: string): Promise<void> {
    await this.insert(
      "writeOwner",
      agentId,
      `INSERT INTO ${this.table("session_owners")} (agent_id, owner_id, written_at) ` +
        "SELECT agent_id, owner_id, now64(9) " +
        "FROM input('agent_id String, owner_id String') FORMAT JSONEachRow",
      [{ agent_id: agentId, owner_id: ownerId }],
    );
  }

  /** Close the client the store created. A client passed in `client` stays open. */
  async dispose(): Promise<void> {
    if (this.ownsClient) await this.client.close();
  }

  private table(name: string): string {
    return `\`${this.prefix}${name}\``;
  }

  private async select<T>(
    operation: ClickHouseStorageOperation,
    query: string,
    agentId: string,
  ): Promise<T[]> {
    await this.ready(operation, agentId);
    try {
      const result = await this.client.query({
        query,
        query_params: { agent: agentId },
        format: "JSONEachRow",
      });
      return await result.json<T>();
    } catch (error) {
      throw new ClickHouseStorageError(operation, error, agentId);
    }
  }

  private async insert(
    operation: ClickHouseStorageOperation,
    agentId: string,
    query: string,
    rows: readonly Record<string, unknown>[],
  ): Promise<void> {
    await this.ready(operation, agentId);
    try {
      const result = await this.client.exec({
        query,
        values: Readable.from(rows.map((row) => `${JSON.stringify(row)}\n`)),
      });
      // The response body has to be read to the end, or the socket is not returned to the pool.
      for await (const _ of result.stream) {
        // nothing to read: an INSERT answers with an empty body
      }
    } catch (error) {
      throw new ClickHouseStorageError(operation, error, agentId);
    }
  }

  private ready(operation: ClickHouseStorageOperation, agentId: string): Promise<void> {
    if (this.migrated === undefined) {
      this.migrated = this.migrate().catch((error: unknown) => {
        this.migrated = undefined;
        throw error;
      });
    }
    return this.migrated.catch((error: unknown) => {
      throw new ClickHouseStorageError(operation, error, agentId);
    });
  }

  private async migrate(): Promise<void> {
    await this.client.command({
      query:
        `CREATE TABLE IF NOT EXISTS ${this.table("session_records")} (` +
        "agent_id String, batch_at DateTime64(9), batch_id String, idx UInt32, record String" +
        ") ENGINE = MergeTree ORDER BY (agent_id, batch_at, batch_id, idx)",
    });
    await this.client.command({
      query:
        `CREATE TABLE IF NOT EXISTS ${this.table("session_owners")} (` +
        "agent_id String, owner_id String, written_at DateTime64(9)" +
        ") ENGINE = ReplacingMergeTree(written_at) ORDER BY agent_id",
    });
  }
}
