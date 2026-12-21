/**
 * The memory index's storage seam (`memory.index.store`, `Memory.openIndex({ store })`, OC-131).
 *
 * A store given to the index holds every row: the index opens it for the memory root, asks it for
 * matches, and never creates `<memory root>/.index/memory.sqlite`. The store used here is the SDK's
 * own SQLite session at a path outside the memory root, so the results it returns are real and the
 * only thing under test is that the index goes through the seam.
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { ConfigurationError } from "../../src/errors.js";
import { LocalAgentMemory } from "../../src/internal/local-agent/local-agent-memory.js";
import { openMemoryDb } from "../../src/internal/memory/index-db.js";
import { IndexManager } from "../../src/internal/memory/index-manager.js";
import { SqliteIndexSession } from "../../src/internal/memory/storage/sqlite-index-session.js";
import { stateRoot } from "../../src/internal/persistence/paths.js";
import { Memory } from "../../src/memory.js";
import type { AgentOptions } from "../../src/types/agent.js";
import type {
  MemoryIndexOpenRequest,
  MemoryIndexSession,
  MemoryIndexStore,
} from "../../src/types/memory-index-store.js";
import { removeTempDirRobust } from "../helpers/temp-workspace.js";

const open: Array<{ close(): void }> = [];
afterEach(() => {
  for (const handle of open.splice(0)) handle.close();
  vi.restoreAllMocks();
});

async function tempDir(label: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `loopzero-index-store-${label}-`));
  onTestFinished(() => removeTempDirRobust(dir));
  return dir;
}

async function workspace(): Promise<string> {
  const cwd = await tempDir("cwd");
  const root = join(stateRoot(cwd), "memory");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "deploys.md"), "# Deploys\n\ndeploy the deploy pipeline\n");
  await writeFile(join(root, "coffee.md"), "# Coffee\n\nthe user likes pour-over coffee\n");
  return cwd;
}

function sqliteIndexPath(cwd: string): string {
  return join(stateRoot(cwd), "memory", ".index", "memory.sqlite");
}

/** A store that records what it was asked and keeps its rows in a SQLite file of its own. */
async function recordingStore(): Promise<
  MemoryIndexStore & { requests: MemoryIndexOpenRequest[] }
> {
  const dir = await tempDir("store");
  const requests: MemoryIndexOpenRequest[] = [];
  return {
    requests,
    async openIndex(request) {
      requests.push(request);
      const session = new SqliteIndexSession(
        await openMemoryDb({ filePath: join(dir, "elsewhere.sqlite") }),
      );
      open.push(session);
      if (request.embedding !== undefined) await session.enableVectors(request.embedding);
      return session;
    },
  };
}

describe("IndexManager with a store", () => {
  it("creates no SQLite file under the memory root", async () => {
    const cwd = await workspace();
    const index = await IndexManager.open({ cwd, store: await recordingStore() });

    await index.sync();

    expect(existsSync(sqliteIndexPath(cwd))).toBe(false);
  });

  it("opens the store for the resolved memory root, keyword-only without an embedding", async () => {
    const cwd = await workspace();
    const store = await recordingStore();

    await IndexManager.open({ cwd, store });

    expect(store.requests).toEqual([{ memoryRoot: join(stateRoot(cwd), "memory") }]);
  });

  it("passes the embedding identity, so the store can drop vectors of another model", async () => {
    const store = await recordingStore();
    const embedding = {
      id: "fake",
      model: "fake-small",
      dimension: 4,
      stats: () => ({ cacheHits: 0, cacheMisses: 0, httpCalls: 0, retries: 0 }),
      embed: (texts: string[]) => Promise.resolve(texts.map(() => [1, 0, 0, 0])),
    };

    await IndexManager.open({ cwd: await workspace(), store, embedding });

    expect(store.requests[0]?.embedding).toEqual({
      providerId: "fake",
      model: "fake-small",
      dimension: 4,
    });
  });

  it("returns the hits the default SQLite index returns for the same corpus", async () => {
    const cwd = await workspace();
    const viaStore = await IndexManager.open({ cwd, store: await recordingStore() });
    const viaDefault = await IndexManager.open({ cwd });
    open.push(viaDefault);
    await viaStore.sync();
    await viaDefault.sync();

    expect(await viaStore.search("deploy")).toEqual(await viaDefault.search("deploy"));
  });

  it("reports the counts the store measured after a sync", async () => {
    const index = await IndexManager.open({
      cwd: await workspace(),
      store: await recordingStore(),
    });

    await index.sync();

    expect(index.status()).toMatchObject({
      filesIndexed: 2,
      countsExact: true,
      backend: "fts-only",
    });
  });

  it("answers a failed keyword search with the substring scan and reports it", async () => {
    const base = await recordingStore();
    const failing: MemoryIndexStore = {
      async openIndex(request) {
        const session = await base.openIndex(request);
        const wrapped: MemoryIndexSession = Object.create(session);
        wrapped.textSearch = () => Promise.reject(new Error("text index unavailable"));
        return wrapped;
      },
    };
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const index = await IndexManager.open({ cwd: await workspace(), store: failing });
    await index.sync();

    const hits = await index.search("pour-over");

    expect(hits.map((h) => h.path)).toEqual(["coffee.md"]);
    expect(hits[0]?.textScore).toBe(0.5);
    expect(stderr.mock.calls.join("")).toContain("text index unavailable");
  });
});

describe("a store and another index location", () => {
  it("refuses a store together with filePath", async () => {
    const attempt = IndexManager.open({
      cwd: await workspace(),
      store: await recordingStore(),
      filePath: "/tmp/other.sqlite",
    });

    await expect(attempt).rejects.toThrow(ConfigurationError);
    await expect(attempt).rejects.toMatchObject({ code: "memory_index_store_conflict" });
  });

  it("refuses a store together with the Lance backend", async () => {
    const attempt = Memory.openIndex({
      cwd: await workspace(),
      store: await recordingStore(),
      backend: "lance",
    });

    await expect(attempt).rejects.toMatchObject({ code: "memory_index_store_conflict" });
  });
});

describe("an agent with memory.index.store", () => {
  it("builds its memory_search index in the store and creates no SQLite file", async () => {
    const cwd = await workspace();
    const store = await recordingStore();
    const options = {
      model: { id: "openai/gpt-4o-mini" },
      memory: { enabled: true, index: { store } },
    } as AgentOptions;
    const memory = new LocalAgentMemory(options, cwd, "agent-with-store");

    const tools = await memory.ensureTools();

    expect(tools?.map((t) => t.name)).toContain("memory_search");
    expect(store.requests).toHaveLength(1);
    expect(existsSync(sqliteIndexPath(cwd))).toBe(false);
  });
});
