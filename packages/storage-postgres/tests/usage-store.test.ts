/** `PostgresUsageStore` against a real PostgreSQL: appends, reads, totals, and an agent writing to it. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Agent, type RunUsageRecord } from "loopzero-sdk";
import { startFakeModelServer } from "loopzero-sdk/testing";
import { afterAll, describe, expect, it } from "vitest";

import { PostgresStorageError, PostgresUsageStore } from "../src/index.js";
import {
  dropCreatedSchemas,
  freshSchemaName,
  NO_PG,
  PG_URL,
  UNREACHABLE_URL,
} from "./_postgres.js";

afterAll(dropCreatedSchemas);

function record(
  runId: string,
  agentId: string,
  at: string,
  overrides: Partial<RunUsageRecord> = {},
): RunUsageRecord {
  return {
    runId,
    agentId,
    model: "openai/gpt-4o-mini",
    status: "finished",
    recordedAt: at,
    usage: {
      inputTokens: 100,
      outputTokens: 20,
      totalTokens: 120,
      requests: [{ inputTokens: 100, outputTokens: 20, totalTokens: 120 }],
    },
    cost: {
      amountUsd: 0.25,
      status: "estimated",
      currency: "USD",
      source: "litellm_snapshot",
      pricingVersion: "2026-11-01",
    },
    ...overrides,
  };
}

async function withStore<T>(
  label: string,
  body: (s: PostgresUsageStore) => Promise<T>,
): Promise<T> {
  const store = new PostgresUsageStore({
    connectionString: PG_URL,
    schemaName: freshSchemaName(label),
  });
  try {
    return await body(store);
  } finally {
    await store.dispose();
  }
}

describe.skipIf(NO_PG)("PostgresUsageStore against a real PostgreSQL", () => {
  it("hands back each record exactly as appended, oldest first", async () => {
    await withStore("roundtrip", async (store) => {
      const later = record("run-2", "agent-a", "2026-12-01T10:00:00.000Z");
      const earlier = record("run-1", "agent-a", "2026-12-01T09:00:00.000Z");
      await store.appendUsage(later);
      await store.appendUsage(earlier);

      const back = await store.list();

      expect(back.map((r) => JSON.stringify(r))).toEqual([
        JSON.stringify(earlier),
        JSON.stringify(later),
      ]);
    });
  });

  it("keeps one record when the same run is appended twice", async () => {
    await withStore("idempotent", async (store) => {
      const r = record("run-dup", "agent-a", "2026-12-01T09:00:00.000Z");
      await store.appendUsage(r);
      await store.appendUsage({ ...r, usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } });

      expect(await store.list()).toEqual([r]);
    });
  });

  it("totals tokens and cost per agent and period, counting runs with no price", async () => {
    await withStore("summary", async (store) => {
      await store.appendUsage(record("r1", "agent-a", "2026-12-01T09:00:00.000Z"));
      await store.appendUsage(record("r2", "agent-a", "2026-12-01T11:00:00.000Z"));
      await store.appendUsage(
        record("r3", "agent-a", "2026-12-01T12:00:00.000Z", { cost: undefined }),
      );
      await store.appendUsage(record("r4", "agent-b", "2026-12-01T09:30:00.000Z"));
      await store.appendUsage(record("r5", "agent-a", "2026-12-02T09:00:00.000Z"));

      const day = await store.summarize({
        agentId: "agent-a",
        from: new Date("2026-12-01T00:00:00.000Z"),
        to: new Date("2026-12-02T00:00:00.000Z"),
      });

      expect(day).toEqual({
        runs: 3,
        inputTokens: 300,
        outputTokens: 60,
        totalTokens: 360,
        costUsd: 0.5,
        unpricedRuns: 1,
      });
    });
  });

  it("summarises an empty selection as zeros", async () => {
    await withStore("summary_empty", async (store) => {
      expect(await store.summarize({ agentId: "nobody" })).toEqual({
        runs: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        costUsd: 0,
        unpricedRuns: 0,
      });
    });
  });

  it("records every run of an agent created with local.usageStore", async () => {
    const schemaName = freshSchemaName("agent_usage");
    const store = new PostgresUsageStore({ connectionString: PG_URL, schemaName });
    const server = await startFakeModelServer({ reply: "done" });
    const cwd = await mkdtemp(join(tmpdir(), "loopzero-pg-usage-"));
    try {
      const agent = await Agent.create({
        apiKey: "local",
        model: server.model,
        local: { cwd, sessionDir: cwd, usageStore: store },
      });
      const run = await (await agent.send("count my tokens")).wait();
      await agent.dispose();

      const back = await store.list({ agentId: agent.agentId });

      expect(back).toHaveLength(1);
      expect(back[0]).toMatchObject({ runId: run.id, usage: run.usage, status: "finished" });
    } finally {
      await store.dispose();
      await server.close();
      await rm(cwd, { recursive: true, force: true });
    }
  });
});

describe("PostgresUsageStore without a server", () => {
  it("rejects an append with a retryable PostgresStorageError", async () => {
    const store = new PostgresUsageStore({ connectionString: UNREACHABLE_URL });

    const failure = await store
      .appendUsage(record("run-x", "agent-a", "2026-12-01T09:00:00.000Z"))
      .catch((e: unknown) => e);
    await store.dispose();

    expect(failure).toBeInstanceOf(PostgresStorageError);
    expect(failure).toMatchObject({ isRetryable: true, code: "postgres_storage_failed" });
  });
});
