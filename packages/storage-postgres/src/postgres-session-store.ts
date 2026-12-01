import type { SessionRecord, SessionStore } from "loopzero-sdk";
import { ConfigurationError } from "loopzero-sdk/errors";
import { SessionBusyError } from "loopzero-sdk/persistence";
import pg from "pg";

import {
  PostgresSchemaDriftError,
  PostgresSchemaTooNewError,
  PostgresStorageError,
  type PostgresStorageOperation,
} from "./errors.js";
import { advisoryLockKey } from "./internal/lock-key.js";
import { applyMigrations, rollbackOrAttach } from "./internal/migrations.js";
import type { PostgresPool, PostgresPoolClient } from "./internal/pool.js";
import { DEFAULT_SCHEMA_NAME, quoteSchemaName } from "./internal/schema-name.js";

/**
 * Options for {@link PostgresSessionStore}. Give exactly one of `connectionString` and `pool`.
 *
 * @public
 */
export interface PostgresSessionStoreOptions {
  /**
   * A `postgres://` or `postgresql://` URL. The store opens its own pool from it, ends that pool on
   * {@link PostgresSessionStore.dispose}, and opens a new one if it is used again afterwards.
   */
  readonly connectionString?: string;
  /**
   * A pool the caller owns, for example one `pg.Pool` shared with other stores. The store never
   * ends it. It must give out session-level connections (see {@link PostgresPool}).
   */
  readonly pool?: PostgresPool;
  /**
   * The PostgreSQL schema that holds the tables. Created when missing. Default `"loopzero"`.
   * Two stores on different schemas of one database are fully independent.
   */
  readonly schemaName?: string;
}

/** A held lease: the connection that owns the advisory lock, and whether it was lost. */
interface Lease {
  readonly client: PostgresPoolClient;
  lost: Error | undefined;
  readonly onError: (err: Error) => void;
}

function isSchemaRefusal(err: unknown): boolean {
  return err instanceof PostgresSchemaTooNewError || err instanceof PostgresSchemaDriftError;
}

/**
 * A {@link SessionStore} that keeps the native session records in PostgreSQL. Pass it as
 * `local.sessionStore`.
 *
 * Same contract as `SqliteSessionStore`: records come back exactly as appended (stored as text, not
 * JSONB, so key order and every value survive), in append order, isolated per agent; an append is
 * one transaction, so a batch lands whole or not at all; a read that cannot reach the database
 * rejects with {@link PostgresStorageError} instead of returning `[]`.
 *
 * Schema: the first call applies the versioned migrations under an advisory lock. A schema written
 * by a newer release rejects every call with {@link PostgresSchemaTooNewError}.
 *
 * Concurrency: appends to one agent are serialised by a transaction-scoped advisory lock, so two
 * hosts appending to the same agent never interleave inside a batch. On top of that the store
 * offers the optional single-writer lease (`acquire` / `release`): a session advisory lock held on
 * a dedicated connection. A second store asking for a held agent gets `SessionBusyError`, and the
 * lease ends by itself if the holder's connection drops, so a crashed process never leaves a
 * session locked.
 *
 * @public
 */
export class PostgresSessionStore implements SessionStore {
  private readonly schemaName: string;
  private readonly quotedSchema: string;
  private readonly connectionString: string | undefined;
  private readonly injectedPool: PostgresPool | undefined;
  private ownedPool: PostgresPool | undefined;
  private readyPromise: Promise<void> | undefined;
  private readonly leases = new Map<string, Promise<Lease>>();

  constructor(options: PostgresSessionStoreOptions) {
    const hasUrl = options.connectionString !== undefined;
    const hasPool = options.pool !== undefined;
    if (hasUrl === hasPool) {
      throw new ConfigurationError(
        "PostgresSessionStore needs exactly one of connectionString and pool " +
          `(got ${hasUrl ? "both" : "neither"})`,
      );
    }
    if (hasUrl && !/^postgres(ql)?:\/\//i.test(options.connectionString ?? "")) {
      throw new ConfigurationError(
        "PostgresSessionStore connectionString must start with postgres:// or postgresql://",
      );
    }
    this.schemaName = options.schemaName ?? DEFAULT_SCHEMA_NAME;
    this.quotedSchema = quoteSchemaName(this.schemaName);
    this.connectionString = options.connectionString;
    this.injectedPool = options.pool;
  }

  private pool(): PostgresPool {
    if (this.injectedPool !== undefined) return this.injectedPool;
    if (this.ownedPool === undefined) {
      const pool = new pg.Pool({ connectionString: this.connectionString });
      // An idle connection the server dropped (restart, failover, admin kill) is emitted here, and
      // an `error` event with no listener crashes the process. The pool already discards that
      // connection and the next query opens a new one, so this reports it and lets work go on.
      pool.on("error", (err: Error) => {
        process.emitWarning(
          `an idle PostgreSQL connection of schema "${this.schemaName}" was closed: ${err.message}`,
          "PostgresIdleConnectionLost",
        );
      });
      this.ownedPool = pool;
    }
    return this.ownedPool;
  }

  private fail(operation: PostgresStorageOperation, err: unknown, agentId?: string): never {
    if (isSchemaRefusal(err) || err instanceof PostgresStorageError) throw err;
    throw new PostgresStorageError(operation, this.schemaName, err, agentId);
  }

  /** Apply the migrations once per pool. A failed attempt is retried on the next call. */
  private ready(): Promise<void> {
    this.readyPromise ??= (async () => {
      const client = await this.pool()
        .connect()
        .catch((err: unknown) => this.fail("migrate", err));
      try {
        await applyMigrations(client, this.schemaName, this.quotedSchema);
        client.release();
      } catch (err) {
        client.release(err instanceof Error ? err : true);
        this.fail("migrate", err);
      }
    })();
    this.readyPromise.catch(() => {
      this.readyPromise = undefined;
    });
    return this.readyPromise;
  }

  async readRecords(agentId: string): Promise<SessionRecord[]> {
    await this.ready();
    try {
      const { rows } = await this.pool().query(
        `SELECT record FROM ${this.quotedSchema}.session_records WHERE agent_id = $1 ORDER BY seq`,
        [agentId],
      );
      return (rows as Array<{ record: string }>).map((r) => JSON.parse(r.record) as SessionRecord);
    } catch (err) {
      this.fail("readRecords", err, agentId);
    }
  }

  async appendRecords(agentId: string, records: readonly SessionRecord[]): Promise<void> {
    if (records.length === 0) return;
    await this.ready();
    const serialized = records.map((r) => JSON.stringify(r));
    let client: PostgresPoolClient;
    try {
      client = await this.pool().connect();
    } catch (err) {
      this.fail("appendRecords", err, agentId);
    }
    try {
      await client.query("BEGIN");
      try {
        await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [
          advisoryLockKey(this.schemaName, "append", agentId),
        ]);
        await client.query(
          `INSERT INTO ${this.quotedSchema}.session_records (agent_id, record) ` +
            "SELECT $1, t.record FROM unnest($2::text[]) WITH ORDINALITY AS t(record, ord) ORDER BY t.ord",
          [agentId, serialized],
        );
        await client.query("COMMIT");
      } catch (err) {
        await rollbackOrAttach(client, err);
        throw err;
      }
      client.release();
    } catch (err) {
      client.release(err instanceof Error ? err : true);
      this.fail("appendRecords", err, agentId);
    }
  }

  /**
   * Take the single-writer lease on `agentId`. Rejects with `SessionBusyError` when another store
   * (in this process or any other) holds it. Holding it already in this store is a no-op, unless
   * the connection that held it was lost, in which case the lease is taken again.
   */
  async acquire(agentId: string): Promise<void> {
    const held = this.leases.get(agentId);
    if (held !== undefined) {
      const lease = await held;
      if (lease.lost === undefined) return;
      this.leases.delete(agentId);
      lease.client.off?.("error", lease.onError);
      lease.client.release(true);
    }
    const taking = this.takeLease(agentId);
    this.leases.set(agentId, taking);
    try {
      await taking;
    } catch (err) {
      this.leases.delete(agentId);
      throw err;
    }
  }

  private async takeLease(agentId: string): Promise<Lease> {
    await this.ready();
    let client: PostgresPoolClient;
    try {
      client = await this.pool().connect();
    } catch (err) {
      this.fail("acquire", err, agentId);
    }
    let taken: boolean;
    try {
      const { rows } = await client.query("SELECT pg_try_advisory_lock($1::bigint) AS taken", [
        advisoryLockKey(this.schemaName, "lease", agentId),
      ]);
      taken = (rows[0] as { taken: boolean } | undefined)?.taken === true;
    } catch (err) {
      client.release(err instanceof Error ? err : true);
      this.fail("acquire", err, agentId);
    }
    if (!taken) {
      client.release();
      throw new SessionBusyError(`postgres:${this.schemaName}/${agentId}`);
    }
    // A checked-out connection has no error listener of the pool's, so a server-side drop would be
    // an unhandled `error` event that ends the process. Losing the connection also loses the lock;
    // the loss is recorded, reported by `release`, and makes the next `acquire` take it again.
    const lease: Lease = {
      client,
      lost: undefined,
      onError: (err: Error) => {
        if (lease.lost !== undefined) return; // the same loss, reported again as the socket closes
        lease.lost = err;
        process.emitWarning(
          `the PostgreSQL connection holding the lease on agent "${agentId}" (schema ` +
            `"${this.schemaName}") was lost, and the lease with it: ${err.message}`,
          "PostgresLeaseLost",
        );
      },
    };
    client.on?.("error", lease.onError);
    return lease;
  }

  /**
   * Give up the lease on `agentId`. A no-op when this store does not hold it. Rejects with
   * {@link PostgresStorageError} when the connection holding the lease was lost before this call:
   * the session was unprotected from that moment on, which the caller may need to know.
   */
  async release(agentId: string): Promise<void> {
    const held = this.leases.get(agentId);
    if (held === undefined) return;
    this.leases.delete(agentId);
    const { client, lost, onError } = await held;
    client.off?.("error", onError);
    if (lost !== undefined) {
      client.release(lost);
      this.fail("release", lost, agentId);
    }
    try {
      await client.query("SELECT pg_advisory_unlock($1::bigint)", [
        advisoryLockKey(this.schemaName, "lease", agentId),
      ]);
    } catch (err) {
      // Destroying the connection ends the session, and the server drops the lock with it.
      client.release(err instanceof Error ? err : true);
      this.fail("release", err, agentId);
    }
    client.release();
  }

  /**
   * Release every lease this store holds and, when the store opened its own pool, end it. The
   * store stays usable: the next call opens a new pool. A pool passed in `pool` is left open.
   */
  async dispose(): Promise<void> {
    const failures: unknown[] = [];
    for (const agentId of [...this.leases.keys()]) {
      await this.release(agentId).catch((err: unknown) => failures.push(err));
    }
    const owned = this.ownedPool;
    this.ownedPool = undefined;
    if (this.injectedPool === undefined) this.readyPromise = undefined;
    if (owned !== undefined) await owned.end().catch((err: unknown) => failures.push(err));
    if (failures.length === 1) this.fail("dispose", failures[0]);
    if (failures.length > 1) {
      this.fail("dispose", new AggregateError(failures, "several resources failed to close"));
    }
  }
}
