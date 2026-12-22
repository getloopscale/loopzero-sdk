/**
 * `MysqlSessionStore` against a MySQL server. The cases run when `LOOPZERO_MYSQL_CONTRACT_URL`
 * names one (CI starts MySQL in a container) and skip otherwise. `LOOPZERO_CONTRACT_REQUIRED=1`
 * turns the skip into a failure.
 */
import { sessionStoreConformanceCases } from "loopzero-sdk/testing";
import { createPool } from "mysql2/promise";
import { describe, expect, it } from "vitest";

import { MysqlSessionStore, MysqlStorageError } from "../src/index.js";

const URL = (process.env.LOOPZERO_MYSQL_CONTRACT_URL ?? "").trim();
if (URL === "" && process.env.LOOPZERO_CONTRACT_REQUIRED === "1") {
  throw new Error("LOOPZERO_CONTRACT_REQUIRED=1 but LOOPZERO_MYSQL_CONTRACT_URL is not set");
}

function record(uuid: string, parentUuid: string | null) {
  return {
    type: "user" as const,
    uuid,
    parentUuid,
    sessionId: "s",
    timestamp: "2026-12-22T00:00:00.000Z",
    message: {
      role: "user" as const,
      content: [{ type: "text" as const, text: `ação ${uuid} 🚀` }],
    },
  };
}

describe.skipIf(URL === "")("MysqlSessionStore against a MySQL server", () => {
  describe("the session store conformance suite", () => {
    const factory = {
      create: async () => new MysqlSessionStore({ url: URL }),
      createUnreachable: async () =>
        new MysqlSessionStore({
          url: "mysql://root:x@127.0.0.1:1/none",
          poolOptions: { connectTimeout: 500 },
        }),
      sharesBackend: true,
    };
    for (const c of sessionStoreConformanceCases(factory)) {
      if (c.skipReason === undefined) it(c.name, c.run);
      else it.skip(`${c.name} (${c.skipReason})`, c.run);
    }
  });

  it("rejects a read of an unreachable server with MysqlStorageError", async () => {
    const store = new MysqlSessionStore({ url: "mysql://root:x@127.0.0.1:1/none" });
    const read = store.readRecords("agent");

    await expect(read).rejects.toBeInstanceOf(MysqlStorageError);
    await expect(read).rejects.toMatchObject({ operation: "readRecords", isRetryable: true });
    await store.dispose();
  });

  it("frees the lease when the connection holding it dies", async () => {
    const agentId = `lease-drop-${Date.now().toString(36)}`;
    const holder = new MysqlSessionStore({ url: URL });
    const next = new MysqlSessionStore({ url: URL });
    await holder.acquire(agentId);
    await expect(next.acquire(agentId)).rejects.toMatchObject({ name: "SessionBusyError" });
    const held = await (
      holder as unknown as { leases: Map<string, Promise<{ connection: { threadId: number } }>> }
    ).leases.get(agentId);

    const admin = createPool(URL);
    await admin.query(`KILL ${held?.connection.threadId}`);
    await admin.end();

    await expect(next.acquire(agentId)).resolves.toBeUndefined();
    await next.dispose();
    // The killed connection may or may not have reported its loss yet, so release may reject.
    await holder.dispose().catch(() => undefined);
  });

  it("keeps two batches appended at once whole and in one order", async () => {
    const agentId = `concurrent-${Date.now().toString(36)}`;
    const a = new MysqlSessionStore({ url: URL });
    const b = new MysqlSessionStore({ url: URL });
    const batch = (prefix: string) => [0, 1, 2].map((i) => record(`${prefix}-${i}`, null));

    await Promise.all([a.appendRecords(agentId, batch("a")), b.appendRecords(agentId, batch("b"))]);

    const uuids = (await a.readRecords(agentId)).map((r) => (r as { uuid: string }).uuid);
    expect(["a-0,a-1,a-2", "b-0,b-1,b-2"]).toContain(uuids.slice(0, 3).join(","));
    expect(uuids).toHaveLength(6);
    await a.dispose();
    await b.dispose();
  });

  it("compares agent ids exactly in tables created by an earlier version", async () => {
    // 0.1.1 created agent_id as utf8mb4_bin text, which ignores trailing spaces (#222).
    const prefix = `old_${Date.now().toString(36)}_`;
    const pool = createPool(URL);
    const padded = "ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin";
    await pool.query(
      `CREATE TABLE \`${prefix}session_records\` (seq BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, agent_id VARCHAR(512) NOT NULL, record LONGTEXT NOT NULL, KEY agent_seq (agent_id, seq)) ${padded}`,
    );
    await pool.query(
      `CREATE TABLE \`${prefix}session_heads\` (agent_id VARCHAR(512) NOT NULL PRIMARY KEY) ${padded}`,
    );
    await pool.query(
      `CREATE TABLE \`${prefix}session_owners\` (agent_id VARCHAR(512) NOT NULL PRIMARY KEY, owner_id VARCHAR(512) NOT NULL) ${padded}`,
    );
    await pool.query(`INSERT INTO \`${prefix}session_records\` (agent_id, record) VALUES (?, ?)`, [
      "kept",
      JSON.stringify(record("old-0", null)),
    ]);
    const store = new MysqlSessionStore({ url: URL, tablePrefix: prefix });

    await store.appendRecords("kept ", [record("new-0", null)]);

    expect(await store.readRecords("kept")).toEqual([record("old-0", null)]);
    expect(await store.readRecords("kept ")).toEqual([record("new-0", null)]);
    await store.dispose();
    for (const name of ["session_records", "session_heads", "session_owners"]) {
      await pool.query(`DROP TABLE \`${prefix}${name}\``);
    }
    await pool.end();
  });

  it("reads back text outside the basic multilingual plane exactly", async () => {
    const store = new MysqlSessionStore({ url: URL });
    const agentId = `unicode-${Date.now().toString(36)}`;
    await store.appendRecords(agentId, [record("u-0", null)]);

    expect(await store.readRecords(agentId)).toEqual([record("u-0", null)]);
    await store.dispose();
  });
});

describe("MysqlSessionStore options", () => {
  it("refuses a table prefix that is not an identifier", () => {
    expect(() => new MysqlSessionStore({ url: "mysql://x", tablePrefix: "a;drop" })).toThrow(
      /letters, digits and _/,
    );
  });
});
