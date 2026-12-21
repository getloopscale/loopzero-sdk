/**
 * The lease stores of durable agent turns: a live lease keeps a second run out, an ended one is
 * taken over by exactly one claimant, and a released one is not taken over at all.
 */
import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type AgentRunLeases,
  createFileAgentRunLeases,
  createInMemoryAgentRunLeases,
  SqliteAgentRunLeases,
} from "../src/index.js";
import { removeTempDirRobust } from "./helpers/temp-workspace.js";

const here = dirname(fileURLToPath(import.meta.url));
const tsxLoader = pathToFileURL(resolve(here, "../../../node_modules/tsx/dist/loader.mjs")).href;
const storesModule = pathToFileURL(
  resolve(here, "../src/internal/agent-run/run-lease-stores.ts"),
).href;
const sqliteModule = pathToFileURL(
  resolve(here, "../src/internal/agent-run/sqlite-run-leases.ts"),
).href;
const sqliteOpenModule = pathToFileURL(
  resolve(here, "../src/internal/persistence/sqlite-open.ts"),
).href;
const run = promisify(execFile);

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lz-run-leases-"));
});
afterEach(async () => {
  await removeTempDirRobust(dir);
});

const stores: Array<[string, () => AgentRunLeases]> = [
  ["in memory", () => createInMemoryAgentRunLeases()],
  ["in a directory", () => createFileAgentRunLeases(join(dir, "leases"))],
  ["in SQLite", () => new SqliteAgentRunLeases({ filePath: join(dir, "leases.db") })],
];

/** Hold `agentId` with a lease that already ended, as a process that died leaves it. */
async function endedLease(leases: AgentRunLeases, agentId: string): Promise<void> {
  expect(await leases.claim(agentId, "dead-run", 1)).toBe(true);
  await new Promise((r) => setTimeout(r, 5));
}

describe.each(stores)("agent run leases %s", (_name, make) => {
  it("refuses a second run while the first one's lease lasts", async () => {
    const leases = make();
    expect(await leases.claim("agent-a", "run-1", 60_000)).toBe(true);

    expect(await leases.claim("agent-a", "run-2", 60_000)).toBe(false);
    expect(await leases.claim("agent-b", "run-3", 60_000)).toBe(true);
  });

  it("lists an ended lease as expired and lets exactly one claimant take it over", async () => {
    const leases = make();
    await endedLease(leases, "agent-a");

    expect((await leases.expired()).map((l) => [l.agentId, l.runId])).toEqual([
      ["agent-a", "dead-run"],
    ]);
    expect(await leases.takeOver("agent-a", "recovery-1", 60_000)).toBe(true);
    expect(await leases.takeOver("agent-a", "recovery-2", 60_000)).toBe(false);
    expect(await leases.expired()).toEqual([]);
  });

  it("does not take over a lease that was released or is still held", async () => {
    const leases = make();
    expect(await leases.claim("agent-a", "run-1", 60_000)).toBe(true);
    expect(await leases.takeOver("agent-a", "recovery", 60_000)).toBe(false);

    await leases.release("agent-a", "run-1");
    expect(await leases.takeOver("agent-a", "recovery", 60_000)).toBe(false);
    expect(await leases.expired()).toEqual([]);
  });

  it("renews only for the run that holds the lease", async () => {
    const leases = make();
    await endedLease(leases, "agent-a");
    expect(await leases.takeOver("agent-a", "recovery", 60_000)).toBe(true);

    expect(await leases.renew("agent-a", "dead-run", 60_000)).toBe(false);
    expect(await leases.renew("agent-a", "recovery", 60_000)).toBe(true);
    await leases.release("agent-a", "dead-run");
    expect(await leases.claim("agent-a", "run-2", 60_000)).toBe(false);
  });

  it("gives an ended lease to exactly one of eight concurrent claimants, 50 rounds in a row", async () => {
    const leases = make();
    for (let round = 0; round < 50; round++) {
      const agentId = `agent-${String(round)}`;
      await endedLease(leases, agentId);

      const won = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          leases.takeOver(agentId, `recovery-${String(i)}`, 60_000),
        ),
      );

      expect(won.filter(Boolean)).toHaveLength(1);
    }
  });
});

const sharedStores: Array<[string, (dir: string) => string, (dir: string) => AgentRunLeases]> = [
  [
    "a directory",
    (d) => `createFileAgentRunLeases(${JSON.stringify(join(d, "leases"))})`,
    (d) => createFileAgentRunLeases(join(d, "leases")),
  ],
  [
    "a SQLite file",
    (d) => `new SqliteAgentRunLeases({ filePath: ${JSON.stringify(join(d, "leases.db"))} })`,
    (d) => new SqliteAgentRunLeases({ filePath: join(d, "leases.db") }),
  ],
  [
    // node:sqlite waits for no lock by default, where better-sqlite3 waits five seconds.
    "a SQLite file opened through node:sqlite",
    (d) =>
      `(await (async () => {
        const { _setDriverLoadersForTests } = await import(${JSON.stringify(sqliteOpenModule)});
        _setDriverLoadersForTests({ betterSqlite3: () => Promise.reject(new Error("not installed")) });
        return new SqliteAgentRunLeases({ filePath: ${JSON.stringify(join(d, "leases.db"))} });
      })())`,
    (d) => new SqliteAgentRunLeases({ filePath: join(d, "leases.db") }),
  ],
];

describe.each(
  sharedStores,
)("agent run leases in %s shared by several processes", (_name, source, make) => {
  it("gives an ended lease to exactly one of eight processes, 10 rounds in a row", async () => {
    const script = `
      const { createFileAgentRunLeases } = await import(${JSON.stringify(storesModule)});
      const { SqliteAgentRunLeases } = await import(${JSON.stringify(sqliteModule)});
      const [agentId, runId, startAt] = process.argv.slice(-3);
      // Every process opens the store at the same instant, as recoverers woken by one timer do.
      while (Date.now() < Number(startAt)) await new Promise((r) => setImmediate(r));
      const won = await ${source(dir)}.takeOver(agentId, runId, 60000);
      process.stdout.write(won ? "won" : "lost");
    `;
    const leases = make(dir);
    for (let round = 0; round < 10; round++) {
      const agentId = `agent-${String(round)}`;
      await endedLease(leases, agentId);

      const startAt = String(Date.now() + 3_000);
      const outputs = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          run(process.execPath, [
            "--import",
            tsxLoader,
            "--input-type=module",
            "-e",
            script,
            agentId,
            `process-${String(i)}`,
            startAt,
          ]),
        ),
      );

      expect(outputs.filter((o) => o.stdout === "won")).toHaveLength(1);
    }
  }, 120_000);
});
