/**
 * End to end through the SDK's public API: an agent writes its session into PostgreSQL, and a new
 * agent resumes it from a fresh store, as a second process or pod would.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Agent } from "loopzero-sdk";
import { afterAll, describe, expect, it } from "vitest";

import { PostgresSessionStore } from "../src/index.js";
import { adminQuery, dropCreatedSchemas, freshSchemaName, NO_PG, PG_URL } from "./_postgres.js";

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
  await dropCreatedSchemas();
});

async function tmp(label: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `loopzero-pg-${label}-`));
  dirs.push(dir);
  return dir;
}

describe.skipIf(NO_PG)("an agent on PostgresSessionStore", () => {
  it("resumes a session written by another agent from a fresh store", async () => {
    const schemaName = freshSchemaName("agent");
    const cwd = await tmp("cwd");
    const writerHome = await tmp("home-a");
    const readerHome = await tmp("home-b");
    const agent = await Agent.create({
      apiKey: "loopzero_test_postgres_store",
      model: { id: "claude-sonnet-4-6" },
      local: {
        cwd,
        baseDir: writerHome,
        sessionStore: new PostgresSessionStore({ connectionString: PG_URL, schemaName }),
      },
    });
    await Agent.injectSessionTurn(agent.agentId, { userText: "ping?", assistantText: "pong." });
    await agent.dispose?.();

    // A different baseDir: nothing on this disk, so the history can only come from PostgreSQL.
    const resumed = await Agent.resume(agent.agentId, {
      apiKey: "loopzero_test_postgres_store",
      local: {
        cwd,
        baseDir: readerHome,
        sessionStore: new PostgresSessionStore({ connectionString: PG_URL, schemaName }),
      },
    });
    const messages = await Agent.transcript(resumed.agentId);
    await resumed.dispose?.();

    expect(messages.map((m) => m.text)).toEqual(["ping?", "pong."]);
    const { rows } = await adminQuery(
      `SELECT count(*)::int AS n FROM "${schemaName}".session_records WHERE agent_id = $1`,
      [agent.agentId],
    );
    expect((rows[0] as { n: number }).n).toBeGreaterThanOrEqual(2);
  });
});
