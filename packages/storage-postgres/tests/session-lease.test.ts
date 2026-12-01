/** The single-writer lease against a real PostgreSQL. */
import { SessionBusyError } from "loopzero-sdk/persistence";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";

import { type PostgresPool, PostgresSessionStore } from "../src/index.js";
import { advisoryLockKey } from "../src/internal/lock-key.js";
import { adminQuery, dropCreatedSchemas, freshSchemaName, NO_PG, PG_URL } from "./_postgres.js";

afterAll(dropCreatedSchemas);

async function waitFor(condition: () => Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`timed out waiting for: ${what}`);
}

describe.skipIf(NO_PG)("PostgresSessionStore lease against a real PostgreSQL", () => {
  it("reports a held agent as SessionBusyError naming the schema and agent", async () => {
    const schemaName = freshSchemaName("busy");
    const holder = new PostgresSessionStore({ connectionString: PG_URL, schemaName });
    const other = new PostgresSessionStore({ connectionString: PG_URL, schemaName });
    await holder.acquire("agent-busy");

    const failure = await other.acquire("agent-busy").then(
      () => undefined,
      (err: unknown) => err,
    );
    await holder.dispose();
    await other.dispose();

    expect(failure).toBeInstanceOf(SessionBusyError);
    expect((failure as SessionBusyError).sessionPath).toBe(`postgres:${schemaName}/agent-busy`);
  });

  it("lets another store take the lease once the holder releases it", async () => {
    const schemaName = freshSchemaName("handover");
    const holder = new PostgresSessionStore({ connectionString: PG_URL, schemaName });
    const next = new PostgresSessionStore({ connectionString: PG_URL, schemaName });
    await holder.acquire("agent-h");
    await holder.release("agent-h");

    await expect(next.acquire("agent-h")).resolves.toBeUndefined();
    await next.dispose();
    await holder.dispose();
  });

  it("frees the lease when the holder's connection dies, as after a crash", async () => {
    const schemaName = freshSchemaName("crash");
    const holder = new PostgresSessionStore({ connectionString: PG_URL, schemaName });
    const next = new PostgresSessionStore({ connectionString: PG_URL, schemaName });
    await holder.acquire("agent-c");
    await expect(next.acquire("agent-c")).rejects.toBeInstanceOf(SessionBusyError);

    const key = BigInt.asUintN(64, BigInt(advisoryLockKey(schemaName, "lease", "agent-c")));
    const terminated = await adminQuery(
      "SELECT pg_terminate_backend(pid) AS done FROM pg_locks WHERE locktype = 'advisory' AND granted " +
        "AND classid = $1::bigint::oid AND objid = $2::bigint::oid AND objsubid = 1",
      [(key >> 32n).toString(), (key & 0xffffffffn).toString()],
    );
    expect(terminated.rows).toEqual([{ done: true }]);
    await waitFor(
      async () =>
        next.acquire("agent-c").then(
          () => true,
          () => false,
        ),
      "the lease to be free after its connection was terminated",
    );
    await next.dispose();
    // The holder learns its lease was lost when it lets go of it.
    await expect(holder.dispose()).rejects.toMatchObject({
      name: "PostgresStorageError",
      operation: "release",
      agentId: "agent-c",
    });
  });

  it("treats a second acquire by the holder as a no-op", async () => {
    const store = new PostgresSessionStore({
      connectionString: PG_URL,
      schemaName: freshSchemaName("again"),
    });
    await store.acquire("agent-a");

    await expect(store.acquire("agent-a")).resolves.toBeUndefined();
    await store.dispose();
  });

  it("does not let a lease on one agent block another agent", async () => {
    const schemaName = freshSchemaName("two_agents");
    const one = new PostgresSessionStore({ connectionString: PG_URL, schemaName });
    const two = new PostgresSessionStore({ connectionString: PG_URL, schemaName });
    await one.acquire("agent-1");

    await expect(two.acquire("agent-2")).resolves.toBeUndefined();
    await one.dispose();
    await two.dispose();
  });

  it("leaves a caller-owned pg.Pool open on dispose", async () => {
    const pool = new pg.Pool({ connectionString: PG_URL });
    const typed: PostgresPool = pool; // tsc fails here if pg.Pool drifts from the declared slice
    const store = new PostgresSessionStore({ pool: typed, schemaName: freshSchemaName("pool") });
    await store.acquire("agent-p");
    await store.dispose();

    const { rows } = await pool.query("SELECT 1 AS alive");
    await pool.end();
    expect(rows).toEqual([{ alive: 1 }]);
  });
});
