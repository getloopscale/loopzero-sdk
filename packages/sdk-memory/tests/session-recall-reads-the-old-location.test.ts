/**
 * Session summaries written by an earlier version sit in the project's `.loopzero/memory/sessions`.
 * Summaries now go under the SDK's memory root, and for one minor version recall still reads the
 * old directory when the new one does not exist, so an upgrade does not lose what was recalled.
 */
import { mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stateRoot } from "loopzero-sdk/persistence";
import { createInMemoryMarkdownProvider, resolveMemoryRoot } from "loopzero-sdk-memory";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

let cwd: string;

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "sdk-memory-legacy-recall-"));
});
afterEach(async () => {
  await rm(cwd, { recursive: true, force: true });
});

async function recordSummary(): Promise<void> {
  const provider = createInMemoryMarkdownProvider();
  const handle = await provider.init({ cwd });
  await provider.recordSessionSummary?.({
    cwd,
    memoryRoot: resolveMemoryRoot(cwd),
    runId: "old-run",
    agentId: "agent-1",
    userText: "the deploy target is Fargate",
    assistantText: "noted",
    status: "finished",
    at: Date.now(),
  });
  provider.dispose(handle);
}

async function recall(userMessage: string): Promise<number> {
  const provider = createInMemoryMarkdownProvider();
  const handle = await provider.init({ cwd });
  const pass = await provider.runActivePass(handle, {
    userMessage,
    history: [],
    agentId: "agent-1",
  });
  provider.dispose(handle);
  return pass.facts.length;
}

describe("session recall after an upgrade", () => {
  it("writes_summaries_under_the_state_root_and_not_into_the_project", async () => {
    await recordSummary();

    expect(await readdir(join(stateRoot(cwd), "memory", "sessions"))).toEqual(["old-run.md"]);
    await expect(readdir(join(cwd, ".loopzero"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("recalls_a_summary_that_only_exists_in_the_old_project_directory", async () => {
    await recordSummary();
    await mkdir(join(cwd, ".loopzero", "memory"), { recursive: true });
    await rename(
      join(stateRoot(cwd), "memory", "sessions"),
      join(cwd, ".loopzero", "memory", "sessions"),
    );

    expect(await recall("Fargate")).toBeGreaterThan(0);
  });
});
