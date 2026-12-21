/**
 * getloopscale/loopzero#109: a `memory_search` over the sessions corpus, made right after another
 * agent's turn finished, sometimes missed that turn.
 *
 * Two causes, each pinned by one case. The transcript of a finished turn is written by the post-run
 * lifecycle, which runs AFTER `send()` resolves, so a search started at that moment can run before
 * the file exists. And the file, once written, reached the index only on the next sync: the agent
 * loop syncs at the end of a run, before the post-run write, and an agent's tools sync once, when
 * they are built. So a search had to wait for the write that is pending for its memory root, then
 * bring the index up to date, before it could see the turn.
 */

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { LocalAgentMemory } from "../../src/internal/local-agent/local-agent-memory.js";
import { resolveMemoryRoot } from "../../src/internal/memory/storage/memory-root.js";
import { trackSessionTranscript } from "../../src/internal/memory/storage/pending-session-transcripts.js";
import { writeSessionSummary } from "../../src/internal/memory/storage/session-summary-writer.js";
import type { AgentOptions } from "../../src/types/agent.js";
import { removeTempDirRobust } from "../helpers/temp-workspace.js";

const OPTIONS = { memory: { enabled: true } } as AgentOptions;

describe("memory_search sees the turn that finished last", () => {
  let cwd: string;

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), "lz-109-cwd-"));
    const state = await mkdtemp(join(tmpdir(), "lz-109-state-"));
    vi.stubEnv("LOOPZERO_STATE_DIR", state);
    onTestFinished(async () => {
      await removeTempDirRobust(cwd);
      await removeTempDirRobust(state);
    });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function searchTool() {
    const tools = await new LocalAgentMemory(OPTIONS, cwd, "agent-search").ensureTools();
    const tool = tools?.find((candidate) => candidate.name === "memory_search");
    if (tool === undefined) throw new Error("memory_search was not built");
    return tool;
  }

  function finishedTurn(word: string) {
    return {
      memoryRoot: resolveMemoryRoot(cwd, OPTIONS.memory),
      runId: `run-${word}`,
      agentId: "agent-other",
      userText: `My code word is ${word}.`,
      assistantText: "Noted.",
      status: "finished" as const,
      at: Date.now(),
    };
  }

  it("finds a transcript written after its tools were built", async () => {
    const tool = await searchTool();
    await writeSessionSummary(finishedTurn("heron-9921"));

    const result = await tool.execute({ query: "heron-9921", corpus: "sessions" });

    expect(result).toContain("heron-9921");
  });

  it("waits for a transcript still being written when the search starts", async () => {
    const tool = await searchTool();
    const turn = finishedTurn("tern-4412");
    const written = trackSessionTranscript(turn.memoryRoot);

    const searched = tool.execute({ query: "tern-4412", corpus: "sessions" });
    await writeSessionSummary(turn);
    written();

    expect(await searched).toContain("tern-4412");
  });
});
