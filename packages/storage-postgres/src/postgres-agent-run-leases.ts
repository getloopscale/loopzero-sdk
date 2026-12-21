import type { AgentRunLeaseRecord, AgentRunLeases } from "loopzero-sdk";

import { AGENT_RUN_TRACK } from "./internal/family-tracks.js";
import { type PostgresConnectionOptions, PostgresStoreBase } from "./internal/store-base.js";

/**
 * Options for {@link PostgresAgentRunLeases}. Give exactly one of `connectionString` and `pool`.
 *
 * @public
 */
export type PostgresAgentRunLeasesOptions = PostgresConnectionOptions;

/**
 * The leases of durable agent turns in PostgreSQL. Pass it as `runLeases` to every agent, in every
 * process and on every machine, that runs the same agents, and to `recoverAgentRuns`, so a turn
 * whose process died is continued by exactly one of the others.
 *
 * Each change is one statement, so two processes that find the same ended lease cannot both take
 * it over, and the lease is timed by the database clock, so hosts with skewed clocks agree. A call
 * that cannot reach the database rejects with `PostgresStorageError`.
 *
 * @public
 */
export class PostgresAgentRunLeases extends PostgresStoreBase implements AgentRunLeases {
  constructor(options: PostgresAgentRunLeasesOptions) {
    super("PostgresAgentRunLeases", options, [AGENT_RUN_TRACK]);
  }

  claim(agentId: string, runId: string, leaseMs: number): Promise<boolean> {
    return this.touched(
      `INSERT INTO ${this.quotedSchema}.agent_run_leases AS held (agent_id, run_id, held_until) ` +
        "VALUES ($1, $2, clock_timestamp() + $3 * interval '1 millisecond') " +
        "ON CONFLICT (agent_id) DO UPDATE SET run_id = EXCLUDED.run_id, held_until = EXCLUDED.held_until " +
        "WHERE held.held_until <= clock_timestamp() OR held.run_id = EXCLUDED.run_id RETURNING agent_id",
      [agentId, runId, leaseMs],
    );
  }

  takeOver(agentId: string, runId: string, leaseMs: number): Promise<boolean> {
    return this.touched(
      `UPDATE ${this.quotedSchema}.agent_run_leases SET run_id = $2, ` +
        "held_until = clock_timestamp() + $3 * interval '1 millisecond' " +
        "WHERE agent_id = $1 AND held_until <= clock_timestamp() RETURNING agent_id",
      [agentId, runId, leaseMs],
    );
  }

  renew(agentId: string, runId: string, leaseMs: number): Promise<boolean> {
    return this.touched(
      `UPDATE ${this.quotedSchema}.agent_run_leases SET held_until = clock_timestamp() + $3 * interval '1 millisecond' ` +
        "WHERE agent_id = $1 AND run_id = $2 RETURNING agent_id",
      [agentId, runId, leaseMs],
    );
  }

  async release(agentId: string, runId: string): Promise<void> {
    await this.query(
      "claimAgentRun",
      `DELETE FROM ${this.quotedSchema}.agent_run_leases WHERE agent_id = $1 AND run_id = $2`,
      [agentId, runId],
    );
  }

  async expired(): Promise<ReadonlyArray<AgentRunLeaseRecord>> {
    const rows = await this.query<{ agent_id: string; run_id: string; until: number }>(
      "readAgentRun",
      "SELECT agent_id, run_id, (extract(epoch FROM held_until) * 1000)::float8 AS until " +
        `FROM ${this.quotedSchema}.agent_run_leases WHERE held_until <= clock_timestamp() ORDER BY held_until`,
    );
    return rows.map((row) => ({ agentId: row.agent_id, runId: row.run_id, until: row.until }));
  }

  private async touched(text: string, values: unknown[]): Promise<boolean> {
    return (await this.query("claimAgentRun", text, values)).length > 0;
  }
}
