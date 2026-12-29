import { mkdtempSync, readdirSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

import { createFileAgentRunLeases } from "../src/index.js";
import { removeTempDirRobustSync } from "./helpers/temp-workspace.js";

/** A directory with a lease of 30 seconds, taken by a process that ran before this one. */
async function leftByAnEarlierProcess(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "single-process-"));
  onTestFinished(() => {
    removeTempDirRobustSync(dir);
  });
  await createFileAgentRunLeases(dir).claim("bot", "earlier", 30_000);
  const before = performance.timeOrigin / 1000 - 5;
  for (const name of readdirSync(dir)) utimesSync(join(dir, name), before, before);
  return dir;
}

describe("a lease of a process that is gone, in a directory only one process uses", () => {
  it("has ended when the next process starts, and is taken over once", async () => {
    const leases = createFileAgentRunLeases(await leftByAnEarlierProcess(), {
      singleProcess: true,
    });
    expect((await leases.expired()).map((one) => one.agentId)).toEqual(["bot"]);
    expect(await leases.takeOver("bot", "now", 30_000)).toBe(true);
    expect(await leases.expired()).toEqual([]);
    expect(await leases.takeOver("bot", "again", 30_000)).toBe(false);
    expect(await leases.claim("bot", "again", 30_000)).toBe(false);
  });

  it("stays held for another store of the same process", async () => {
    const dir = await leftByAnEarlierProcess();
    await createFileAgentRunLeases(dir, { singleProcess: true }).claim("other", "now", 30_000);
    const second = createFileAgentRunLeases(dir, { singleProcess: true });
    expect(await second.claim("other", "again", 30_000)).toBe(false);
  });

  it("runs its full time in a directory that processes share", async () => {
    const leases = createFileAgentRunLeases(await leftByAnEarlierProcess());
    expect(await leases.expired()).toEqual([]);
    expect(await leases.claim("bot", "now", 30_000)).toBe(false);
  });
});
