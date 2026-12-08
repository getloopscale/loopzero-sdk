/**
 * Moving the SDK's local stores into PostgreSQL: a `SqliteSessionStore` file into
 * `PostgresSessionStore`, and the markdown memory into `PostgresMemory`.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { addMemoryFact, ConfigurationError, type SessionRecord } from "loopzero-sdk";
import { SqliteSessionStore } from "loopzero-sdk/persistence";
import { afterAll, describe, expect, it } from "vitest";

import {
  importMarkdownMemory,
  importSqliteSessions,
  PostgresMemory,
  PostgresSessionStore,
  PostgresTargetNotEmptyError,
} from "../src/index.js";
import { dropCreatedSchemas, freshSchemaName, NO_PG, PG_URL } from "./_postgres.js";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
  await dropCreatedSchemas();
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "loopzero-pg-import-"));
  dirs.push(dir);
  return dir;
}

function turn(uuid: string, parentUuid: string | null, text: string): SessionRecord {
  return {
    type: "user",
    uuid,
    parentUuid,
    sessionId: "import",
    timestamp: "2026-12-01T00:00:00.000Z",
    message: { role: "user", content: [{ type: "text", text }] },
  } as SessionRecord;
}

async function sqliteFileWith(agents: Record<string, SessionRecord[]>): Promise<string> {
  const filePath = join(await tempDir(), "sessions.db");
  const sqlite = new SqliteSessionStore({ filePath });
  for (const [agentId, records] of Object.entries(agents))
    await sqlite.appendRecords(agentId, records);
  await sqlite.dispose();
  return filePath;
}

describe.skipIf(NO_PG)("importSqliteSessions", () => {
  it("copies every agent's records in order, reading back what the SQLite store held", async () => {
    const history = {
      "agent-1": [turn("a", null, "first"), turn("b", "a", "second"), turn("c", "b", "naïve 🚀")],
      "agent-2": [turn("x", null, "other agent")],
    };
    const sqliteFilePath = await sqliteFileWith(history);
    const target = new PostgresSessionStore({
      connectionString: PG_URL,
      schemaName: freshSchemaName("imp"),
    });

    const summary = await importSqliteSessions({ sqliteFilePath, target });

    try {
      expect(summary).toEqual({ agents: { "agent-1": 3, "agent-2": 1 }, records: 4 });
      const sqlite = new SqliteSessionStore({ filePath: sqliteFilePath });
      for (const agentId of Object.keys(history)) {
        expect(await target.readRecords(agentId)).toEqual(await sqlite.readRecords(agentId));
      }
      await sqlite.dispose();
    } finally {
      await target.dispose();
    }
  });

  it("refuses a second import before copying anything, so no history is doubled", async () => {
    const sqliteFilePath = await sqliteFileWith({ "agent-1": [turn("a", null, "only once")] });
    const target = new PostgresSessionStore({
      connectionString: PG_URL,
      schemaName: freshSchemaName("imp_twice"),
    });
    await importSqliteSessions({ sqliteFilePath, target });

    const failure = await importSqliteSessions({ sqliteFilePath, target }).catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(PostgresTargetNotEmptyError);
    expect((failure as Error).message).toContain('session_records of agent "agent-1"');
    expect(await target.readRecords("agent-1")).toHaveLength(1);
    await target.dispose();
  });
});

describe("importSqliteSessions without a source file", () => {
  it("rejects a path that is not a SQLite file with ConfigurationError naming it", async () => {
    const missing = join(await tempDir(), "nope.db");
    const target = new PostgresSessionStore({
      connectionString: "postgres://unused@127.0.0.1:1/x",
    });

    const failure = await importSqliteSessions({ sqliteFilePath: missing, target }).catch(
      (e: unknown) => e,
    );

    expect(failure).toBeInstanceOf(ConfigurationError);
    expect((failure as Error).message).toContain(missing);
  });
});

describe.skipIf(NO_PG)("importMarkdownMemory", () => {
  it("copies the markdown memory once, adding only new facts on a second run", async () => {
    const cwd = await tempDir();
    await addMemoryFact(cwd, "The dentist appointment is on Tuesday");
    await addMemoryFact(cwd, "Paulo prefers espresso");
    const memory = new PostgresMemory({
      connectionString: PG_URL,
      schemaName: freshSchemaName("md"),
    });
    const context = { userId: "paulo" };

    try {
      const first = await importMarkdownMemory({ cwd, memory, context });
      await addMemoryFact(cwd, "The car is due for service");
      const second = await importMarkdownMemory({ cwd, memory, context });

      expect(first).toEqual({ imported: 2, skipped: 0 });
      expect(second).toEqual({ imported: 1, skipped: 2 });
      expect((await memory.recall("dentist", context)).map((f) => f.content)).toEqual([
        "The dentist appointment is on Tuesday",
      ]);
    } finally {
      await memory.dispose();
    }
  });
});
