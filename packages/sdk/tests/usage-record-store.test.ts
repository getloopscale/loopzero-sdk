/**
 * `local.usageStore` (OC-131): an agent appends one usage record per run to an injected store.
 *
 * Two layers, as in `session-transcript-memory-disabled.test.ts`. The end-to-end case goes through
 * `Agent.create().send()` so a `LocalAgent` that forgot to forward the option fails here; the
 * lifecycle cases pin the decision itself (no usage, failing store) without a whole agent.
 */
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { Agent } from "../src/agent.js";
import * as diagnostics from "../src/internal/diagnostics.js";
import { recordRunUsage } from "../src/internal/runtime/lifecycle/post-run-lifecycle.js";
import { startFakeModelServer } from "../src/testing/index.js";
import type { RunResult } from "../src/types/run.js";
import type { RunUsageRecord, UsageRecordStore } from "../src/types/usage-record-store.js";
import { removeTempDirRobust } from "./helpers/temp-workspace.js";

class RecordingUsageStore implements UsageRecordStore {
  readonly records: RunUsageRecord[] = [];
  async appendUsage(record: RunUsageRecord): Promise<void> {
    this.records.push(record);
  }
}

const RESULT_WITH_USAGE: RunResult = {
  id: "run-usage-1",
  status: "error",
  usage: { inputTokens: 120, outputTokens: 30, totalTokens: 150 },
  cost: {
    amountUsd: 0.0021,
    status: "estimated",
    currency: "USD",
    source: "litellm_snapshot",
    pricingVersion: "2026-11-01",
  },
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("local.usageStore", () => {
  it("receives one record per run when an agent sends through Agent.create", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "loopzero-usage-cwd-"));
    const sessionDir = await mkdtemp(join(tmpdir(), "loopzero-usage-home-"));
    const store = new RecordingUsageStore();
    const server = await startFakeModelServer({ reply: "noted" });
    try {
      const agent = await Agent.create({
        apiKey: "local",
        model: server.model,
        local: { cwd, sessionDir, usageStore: store },
      });
      const first = await (await agent.send("first question")).wait();
      const second = await (await agent.send("second question")).wait();
      // `dispose` waits for the send mutex the post-run lifecycle holds, so both appends are done.
      await agent.dispose();

      expect(
        first.usage,
        "the fake server reports usage, or this case proves nothing",
      ).toBeDefined();
      expect(store.records.map((r) => r.runId)).toEqual([first.id, second.id]);
      expect(store.records[0]).toMatchObject({
        agentId: agent.agentId,
        model: server.model.id,
        status: "finished",
        usage: first.usage,
      });
      expect(Number.isNaN(Date.parse(store.records[0]?.recordedAt ?? ""))).toBe(false);
    } finally {
      await server.close();
      await removeTempDirRobust(cwd);
      await removeTempDirRobust(sessionDir);
    }
  });

  it("records a failed run that reported usage, with its cost", async () => {
    const store = new RecordingUsageStore();

    await recordRunUsage(
      { usageStore: store, agentId: "agent-u", model: "m-1" },
      RESULT_WITH_USAGE,
    );

    expect(store.records).toEqual([
      {
        runId: "run-usage-1",
        agentId: "agent-u",
        model: "m-1",
        status: "error",
        recordedAt: expect.any(String),
        usage: RESULT_WITH_USAGE.usage,
        cost: RESULT_WITH_USAGE.cost,
      },
    ]);
  });

  it("appends nothing for a run that reported no usage", async () => {
    const store = new RecordingUsageStore();

    await recordRunUsage(
      { usageStore: store, agentId: "agent-u", model: "m-1" },
      { id: "run-none", status: "finished", result: "ok" },
    );

    expect(store.records).toEqual([]);
  });

  it("reports a failing store on the diagnostics channel, naming the run, instead of throwing", async () => {
    const lines: string[] = [];
    vi.spyOn(diagnostics, "diag").mockImplementation((line: string) => {
      lines.push(line);
    });
    const failing: UsageRecordStore = {
      appendUsage: async () => {
        throw new Error("database is down");
      },
    };

    await expect(
      recordRunUsage({ usageStore: failing, agentId: "agent-u", model: "m-1" }, RESULT_WITH_USAGE),
    ).resolves.toBeUndefined();

    expect(lines.join("")).toContain(
      "usage record append failed (run run-usage-1, agent agent-u): database is down",
    );
  });
});
