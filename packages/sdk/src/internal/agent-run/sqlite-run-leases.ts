/**
 * The leases of durable agent turns in one SQLite file, for every process on one machine.
 *
 * Internal module; the class is public through the package index.
 */

import type { AgentRunLeaseRecord, AgentRunLeases } from "../../types/agent-run-leases.js";
import { openSqliteResilient, type ResilientSqliteDb } from "../persistence/sqlite-open.js";

/** Options for {@link SqliteAgentRunLeases}. @public */
export interface SqliteAgentRunLeasesOptions {
  /** Absolute path of the SQLite file. Parent directories are created. */
  filePath: string;
}

interface Stmt {
  run(...args: unknown[]): unknown;
  all(...args: unknown[]): unknown[];
}
interface Db extends ResilientSqliteDb {
  prepare(sql: string): Stmt;
}

/**
 * Agent run leases (`AgentOptions.runLeases`) in one SQLite file, shared by every process on this
 * machine that opens it. Each change is one statement, so two processes that find the same ended
 * lease cannot both take it over. Uses `better-sqlite3` when installed, else the built-in
 * `node:sqlite`.
 *
 * @public
 */
export class SqliteAgentRunLeases implements AgentRunLeases {
  private readonly filePath: string;
  private dbPromise: Promise<Db> | undefined;

  constructor(options: SqliteAgentRunLeasesOptions) {
    this.filePath = options.filePath;
  }

  private db(): Promise<Db> {
    this.dbPromise ??= openSqliteResilient<Db>({
      filePath: this.filePath,
      label: "agent-run-leases",
      recoverCorrupt: false,
      onOpen: (db) => {
        db.exec(
          "PRAGMA busy_timeout = 5000;" +
            "CREATE TABLE IF NOT EXISTS agent_run_leases (agent_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, until INTEGER NOT NULL);",
        );
      },
    });
    this.dbPromise.catch(() => {
      this.dbPromise = undefined; // allow retry after a failed open
    });
    return this.dbPromise;
  }

  private async changed(sql: string, ...args: unknown[]): Promise<boolean> {
    return (await this.db()).prepare(sql).all(...args).length > 0;
  }

  claim(agentId: string, runId: string, leaseMs: number): Promise<boolean> {
    const now = Date.now();
    return this.changed(
      "INSERT INTO agent_run_leases (agent_id, run_id, until) VALUES (?, ?, ?) " +
        "ON CONFLICT (agent_id) DO UPDATE SET run_id = excluded.run_id, until = excluded.until " +
        "WHERE agent_run_leases.until <= ? OR agent_run_leases.run_id = excluded.run_id RETURNING agent_id",
      agentId,
      runId,
      now + leaseMs,
      now,
    );
  }

  takeOver(agentId: string, runId: string, leaseMs: number): Promise<boolean> {
    const now = Date.now();
    return this.changed(
      "UPDATE agent_run_leases SET run_id = ?, until = ? WHERE agent_id = ? AND until <= ? RETURNING agent_id",
      runId,
      now + leaseMs,
      agentId,
      now,
    );
  }

  renew(agentId: string, runId: string, leaseMs: number): Promise<boolean> {
    return this.changed(
      "UPDATE agent_run_leases SET until = ? WHERE agent_id = ? AND run_id = ? RETURNING agent_id",
      Date.now() + leaseMs,
      agentId,
      runId,
    );
  }

  async release(agentId: string, runId: string): Promise<void> {
    (await this.db())
      .prepare("DELETE FROM agent_run_leases WHERE agent_id = ? AND run_id = ?")
      .run(agentId, runId);
  }

  async expired(): Promise<ReadonlyArray<AgentRunLeaseRecord>> {
    const rows = (await this.db())
      .prepare(
        "SELECT agent_id, run_id, until FROM agent_run_leases WHERE until <= ? ORDER BY until",
      )
      .all(Date.now()) as Array<{ agent_id: string; run_id: string; until: number }>;
    return rows.map((r) => ({ agentId: r.agent_id, runId: r.run_id, until: Number(r.until) }));
  }

  async dispose(): Promise<void> {
    const p = this.dbPromise;
    this.dbPromise = undefined;
    if (p) (await p).close();
  }
}
