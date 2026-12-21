/**
 * `PostgresAgentRunLeases` against a real PostgreSQL: a live lease keeps a second run out, and an
 * ended one is taken over by exactly one of the processes that find it.
 */
import { afterAll, describe, expect, it } from "vitest";

import { PostgresAgentRunLeases } from "../src/index.js";
import { adminQuery, dropCreatedSchemas, freshSchemaName, NO_PG, PG_URL } from "./_postgres.js";

afterAll(dropCreatedSchemas);

function leasesIn(schemaName: string): PostgresAgentRunLeases {
  return new PostgresAgentRunLeases({ connectionString: PG_URL, schemaName });
}

/** End every lease in `schema`, as a process that died leaves them. */
async function endLeases(schema: string): Promise<void> {
  await adminQuery(
    `UPDATE "${schema}".agent_run_leases SET held_until = clock_timestamp() - interval '1 second'`,
  );
}

describe.skipIf(NO_PG)("PostgresAgentRunLeases against a real PostgreSQL", () => {
  it("refuses a second run while the first one's lease lasts", async () => {
    const leases = leasesIn(freshSchemaName("agent_runs_held"));
    try {
      expect(await leases.claim("agent-a", "run-1", 60_000)).toBe(true);

      expect(await leases.claim("agent-a", "run-2", 60_000)).toBe(false);
      expect(await leases.takeOver("agent-a", "recovery", 60_000)).toBe(false);
      expect(await leases.expired()).toEqual([]);
    } finally {
      await leases.dispose();
    }
  });

  it("lists an ended lease and lets one claimant take it over", async () => {
    const schema = freshSchemaName("agent_runs_ended");
    const leases = leasesIn(schema);
    try {
      await leases.claim("agent-a", "dead-run", 60_000);
      await endLeases(schema);

      expect((await leases.expired()).map((l) => [l.agentId, l.runId])).toEqual([
        ["agent-a", "dead-run"],
      ]);
      expect(await leases.takeOver("agent-a", "recovery-1", 60_000)).toBe(true);
      expect(await leases.takeOver("agent-a", "recovery-2", 60_000)).toBe(false);
      expect(await leases.renew("agent-a", "dead-run", 60_000)).toBe(false);
    } finally {
      await leases.dispose();
    }
  });

  it("does not take over a released lease", async () => {
    const leases = leasesIn(freshSchemaName("agent_runs_released"));
    try {
      await leases.claim("agent-a", "run-1", 60_000);
      await leases.release("agent-a", "run-1");

      expect(await leases.takeOver("agent-a", "recovery", 60_000)).toBe(false);
      expect(await leases.claim("agent-a", "run-2", 60_000)).toBe(true);
    } finally {
      await leases.dispose();
    }
  });

  it("gives an ended lease to exactly one of two recoverers, 50 rounds in a row", async () => {
    const schema = freshSchemaName("agent_runs_race");
    const first = leasesIn(schema);
    const second = leasesIn(schema);
    try {
      for (let round = 0; round < 50; round++) {
        const agentId = `agent-${String(round)}`;
        await first.claim(agentId, "dead-run", 60_000);
        await endLeases(schema);

        const won = await Promise.all([
          first.takeOver(agentId, "recoverer-1", 60_000),
          second.takeOver(agentId, "recoverer-2", 60_000),
        ]);

        expect(won.filter(Boolean)).toHaveLength(1);
      }
    } finally {
      await Promise.all([first.dispose(), second.dispose()]);
    }
  });
});
