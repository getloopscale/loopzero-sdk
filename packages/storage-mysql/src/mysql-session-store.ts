import { createHash } from "node:crypto";

import {
  type ForkRecordsOptions,
  type ForkRecordsResult,
  SessionForkError,
  type SessionRecord,
  type SessionStore,
  selectForkedRecords,
} from "loopzero-sdk";
import { SessionBusyError } from "loopzero-sdk/persistence";
import { createPool, type Pool, type PoolConnection, type PoolOptions } from "mysql2/promise";

import { MysqlStorageError, type MysqlStorageOperation } from "./errors.js";

/** The agent_id column: bytes, compared exactly, up to 512 characters of UTF-8. */
const AGENT_ID_COLUMN = "VARBINARY(2048) NOT NULL";
/** Options for {@link MysqlSessionStore}. @public */
export interface MysqlSessionStoreOptions {
  /** A pool you created with `mysql2/promise`. The store never ends it. */
  readonly pool?: Pool;
  /** `mysql://user:password@host:port/database` for a pool the store creates and ends on `dispose`. */
  readonly url?: string;
  /** Options for that pool, merged over `url`. */
  readonly poolOptions?: PoolOptions;
  /** Put before every table name. Letters, digits and `_`. Default `"loopzero_"`. */
  readonly tablePrefix?: string;
}

const PREFIX = /^[A-Za-z0-9_]*$/;

/** A held lease: the connection that owns the named lock, and whether it was lost. */
interface Lease {
  readonly connection: PoolConnection;
  lost: Error | undefined;
  readonly onError: (error: Error) => void;
}

/**
 * A {@link SessionStore} that keeps the native session records in MySQL 8. Pass it as
 * `local.sessionStore`.
 *
 * Records are stored as text, so they come back exactly as appended, in append order. An append is
 * one transaction that first locks the agent's row in the heads table, so two hosts appending to
 * one agent never interleave inside a batch. A read that cannot reach the server rejects with
 * {@link MysqlStorageError} instead of returning `[]`. The first call creates the tables.
 *
 * The single-writer lease is a named lock (`GET_LOCK`) held on a dedicated connection. A second
 * store asking for a held agent gets `SessionBusyError`, and the lock ends with the connection, so
 * a crashed process never leaves a session locked.
 *
 * @public
 */
export class MysqlSessionStore implements SessionStore {
  private readonly prefix: string;
  private readonly given: Pool | undefined;
  private owned: Pool | undefined;
  private migrated: Promise<void> | undefined;
  private readonly leases = new Map<string, Promise<Lease>>();

  constructor(private readonly options: MysqlSessionStoreOptions) {
    if ((options.pool === undefined) === (options.url === undefined)) {
      throw new TypeError("MysqlSessionStore: give `pool` or `url`, exactly one");
    }
    if (options.pool !== undefined && options.poolOptions !== undefined) {
      throw new TypeError(
        "MysqlSessionStore: `poolOptions` applies only to a pool made from `url`",
      );
    }
    this.prefix = options.tablePrefix ?? "loopzero_";
    if (!PREFIX.test(this.prefix)) {
      throw new TypeError(
        `MysqlSessionStore: tablePrefix ${JSON.stringify(this.prefix)} may hold only letters, digits and _`,
      );
    }
    this.given = options.pool;
  }

  async readRecords(agentId: string): Promise<SessionRecord[]> {
    const rows = await this.query<{ record: string }>(
      "readRecords",
      `SELECT record FROM ${this.table("session_records")} WHERE agent_id = ? ORDER BY seq`,
      [agentId],
      agentId,
    );
    return rows.map((row) => JSON.parse(row.record) as SessionRecord);
  }

  async appendRecords(agentId: string, records: readonly SessionRecord[]): Promise<void> {
    if (records.length === 0) return;
    await this.transaction("appendRecords", agentId, async (connection) => {
      await this.lockAgent(connection, agentId);
      await this.insertRecords(connection, agentId, records);
    });
  }

  async readOwner(agentId: string): Promise<string | undefined> {
    const rows = await this.query<{ owner_id: string }>(
      "readOwner",
      `SELECT owner_id FROM ${this.table("session_owners")} WHERE agent_id = ?`,
      [agentId],
      agentId,
    );
    return rows[0]?.owner_id;
  }

  async writeOwner(agentId: string, ownerId: string): Promise<void> {
    await this.query(
      "writeOwner",
      `INSERT INTO ${this.table("session_owners")} (agent_id, owner_id) VALUES (?, ?) ` +
        "ON DUPLICATE KEY UPDATE owner_id = VALUES(owner_id)",
      [agentId, ownerId],
      agentId,
    );
  }

  /**
   * Copy `sourceAgentId`'s records, or the part `options` selects, into `targetAgentId`, which must
   * have none. One transaction holds the target's row lock, so no append to the target lands
   * between the emptiness check and the copy; the source is only read.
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
    return this.transaction("forkRecords", targetAgentId, async (connection) => {
      await this.lockAgent(connection, targetAgentId);
      const [counted] = await connection.query(
        `SELECT COUNT(*) AS count FROM ${this.table("session_records")} WHERE agent_id = ?`,
        [targetAgentId],
      );
      const count = Number((counted as { count: number }[])[0]?.count ?? 0);
      if (count > 0) {
        throw new SessionForkError(
          `forkRecords: target session "${targetAgentId}" already has ${count} record(s); fork into a new id`,
          "session_fork_target_exists",
        );
      }
      const [source] = await connection.query(
        `SELECT record FROM ${this.table("session_records")} WHERE agent_id = ? ORDER BY seq`,
        [sourceAgentId],
      );
      const selected = selectForkedRecords(
        (source as { record: string }[]).map((row) => JSON.parse(row.record) as SessionRecord),
        options,
      );
      if (selected.length > 0) await this.insertRecords(connection, targetAgentId, selected);
      return { copied: selected.length };
    });
  }

  /**
   * Take the single-writer lease on `agentId`. Rejects with `SessionBusyError` when another
   * connection holds it. Holding it already in this store is a no-op, unless the connection that
   * held it was lost, in which case the lease is taken again.
   */
  async acquire(agentId: string): Promise<void> {
    const held = this.leases.get(agentId);
    if (held !== undefined) {
      const lease = await held;
      if (lease.lost === undefined) return;
      this.leases.delete(agentId);
      lease.connection.off("error", lease.onError);
      lease.connection.destroy();
    }
    const taking = this.takeLease(agentId);
    this.leases.set(agentId, taking);
    try {
      await taking;
    } catch (error) {
      this.leases.delete(agentId);
      throw error;
    }
  }

  /**
   * Give up the lease on `agentId`. A no-op when this store does not hold it. Rejects with
   * {@link MysqlStorageError} when the connection holding it was lost before this call.
   */
  async release(agentId: string): Promise<void> {
    const held = this.leases.get(agentId);
    if (held === undefined) return;
    this.leases.delete(agentId);
    const { connection, lost, onError } = await held;
    connection.off("error", onError);
    if (lost !== undefined) {
      connection.destroy();
      throw new MysqlStorageError("release", lost, agentId);
    }
    try {
      await connection.query("SELECT RELEASE_LOCK(?)", [this.lockName(agentId)]);
    } catch (error) {
      // Destroying the connection ends its session, and the server drops the lock with it.
      connection.destroy();
      throw new MysqlStorageError("release", error, agentId);
    }
    connection.release();
  }

  /** Release every lease this store holds and end the pool it created. */
  async dispose(): Promise<void> {
    const failures: unknown[] = [];
    for (const agentId of [...this.leases.keys()]) {
      await this.release(agentId).catch((error: unknown) => failures.push(error));
    }
    const owned = this.owned;
    this.owned = undefined;
    this.migrated = undefined;
    if (owned !== undefined) {
      await owned
        .end()
        .catch((error: unknown) => failures.push(new MysqlStorageError("dispose", error)));
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1)
      throw new AggregateError(failures, "MysqlSessionStore: dispose failed");
  }

  private async takeLease(agentId: string): Promise<Lease> {
    const pool = await this.ready("acquire", agentId);
    let connection: PoolConnection;
    try {
      connection = await pool.getConnection();
    } catch (error) {
      throw new MysqlStorageError("acquire", error, agentId);
    }
    let taken: boolean;
    try {
      const [rows] = await connection.query("SELECT GET_LOCK(?, 0) AS taken", [
        this.lockName(agentId),
      ]);
      taken = Number((rows as { taken: number | null }[])[0]?.taken) === 1;
    } catch (error) {
      connection.destroy();
      throw new MysqlStorageError("acquire", error, agentId);
    }
    if (!taken) {
      connection.release();
      throw new SessionBusyError(`mysql:${this.prefix}/${agentId}`);
    }
    // A lost connection loses the lock; the loss is recorded, reported by `release`, and makes the
    // next `acquire` take the lock again.
    const lease: Lease = {
      connection,
      lost: undefined,
      onError: (error: Error) => {
        if (lease.lost !== undefined) return;
        lease.lost = error;
        process.emitWarning(
          `the MySQL connection holding the lease on agent "${agentId}" was lost, and the lease with it: ${error.message}`,
          "MysqlLeaseLost",
        );
      },
    };
    connection.on("error", lease.onError);
    return lease;
  }

  /** A lock name under MySQL's 64 character limit, unique per table prefix and agent. */
  private lockName(agentId: string): string {
    return `lz:${createHash("sha256").update(`${this.prefix}\0${agentId}`).digest("hex").slice(0, 40)}`;
  }

  private table(name: string): string {
    return `\`${this.prefix}${name}\``;
  }

  private async lockAgent(connection: PoolConnection, agentId: string): Promise<void> {
    await connection.query(
      `INSERT INTO ${this.table("session_heads")} (agent_id) VALUES (?) ` +
        "ON DUPLICATE KEY UPDATE agent_id = agent_id",
      [agentId],
    );
    await connection.query(
      `SELECT agent_id FROM ${this.table("session_heads")} WHERE agent_id = ? FOR UPDATE`,
      [agentId],
    );
  }

  private async insertRecords(
    connection: PoolConnection,
    agentId: string,
    records: readonly SessionRecord[],
  ): Promise<void> {
    await connection.query(
      `INSERT INTO ${this.table("session_records")} (agent_id, record) VALUES ?`,
      [records.map((record) => [agentId, JSON.stringify(record)])],
    );
  }

  private async query<T>(
    operation: MysqlStorageOperation,
    sql: string,
    values: unknown[],
    agentId: string,
  ): Promise<T[]> {
    const pool = await this.ready(operation, agentId);
    try {
      const [rows] = await pool.query(sql, values);
      return rows as T[];
    } catch (error) {
      throw new MysqlStorageError(operation, error, agentId);
    }
  }

  private async transaction<T>(
    operation: MysqlStorageOperation,
    agentId: string,
    body: (connection: PoolConnection) => Promise<T>,
  ): Promise<T> {
    const pool = await this.ready(operation, agentId);
    let connection: PoolConnection;
    try {
      connection = await pool.getConnection();
    } catch (error) {
      throw new MysqlStorageError(operation, error, agentId);
    }
    try {
      await connection.beginTransaction();
      const result = await body(connection);
      await connection.commit();
      connection.release();
      return result;
    } catch (error) {
      try {
        await connection.rollback();
        connection.release();
      } catch {
        // The rollback failed on a broken connection; destroying it ends the transaction anyway.
        connection.destroy();
      }
      if (error instanceof SessionForkError) throw error;
      throw new MysqlStorageError(operation, error, agentId);
    }
  }

  private pool(): Pool {
    if (this.given !== undefined) return this.given;
    if (this.owned === undefined) {
      this.owned = createPool({ uri: this.options.url, ...this.options.poolOptions });
    }
    return this.owned;
  }

  private ready(operation: MysqlStorageOperation, agentId: string): Promise<Pool> {
    if (this.migrated === undefined) {
      this.migrated = this.migrate().catch((error: unknown) => {
        this.migrated = undefined;
        throw error;
      });
    }
    return this.migrated.then(
      () => this.pool(),
      (error: unknown) => {
        throw new MysqlStorageError(operation, error, agentId);
      },
    );
  }

  private async migrate(): Promise<void> {
    const pool = this.pool();
    // agent_id is binary so ids compare byte for byte. A text column in utf8mb4_bin pads, so
    // "x" and "x " would be one agent (#222). 2048 bytes hold 512 characters of any script.
    await pool.query(
      `CREATE TABLE IF NOT EXISTS ${this.table("session_records")} (` +
        "seq BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, " +
        `agent_id ${AGENT_ID_COLUMN}, ` +
        "record LONGTEXT NOT NULL, " +
        "KEY agent_seq (agent_id, seq)" +
        ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin",
    );
    await pool.query(
      `CREATE TABLE IF NOT EXISTS ${this.table("session_heads")} (` +
        `agent_id ${AGENT_ID_COLUMN} PRIMARY KEY` +
        ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin",
    );
    await pool.query(
      `CREATE TABLE IF NOT EXISTS ${this.table("session_owners")} (` +
        `agent_id ${AGENT_ID_COLUMN} PRIMARY KEY, ` +
        "owner_id VARCHAR(512) NOT NULL" +
        ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin",
    );
    // Tables created by 0.1.1 hold agent_id as text: convert them. The stored bytes stay the same.
    const [columns] = await pool.query(
      "SELECT TABLE_NAME AS name FROM information_schema.COLUMNS " +
        "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?, ?, ?) " +
        "AND COLUMN_NAME = 'agent_id' AND DATA_TYPE <> 'varbinary'",
      ["session_records", "session_heads", "session_owners"].map((name) => this.prefix + name),
    );
    for (const { name } of columns as { name: string }[]) {
      await pool.query(`ALTER TABLE \`${name}\` MODIFY agent_id ${AGENT_ID_COLUMN}`);
    }
  }
}
