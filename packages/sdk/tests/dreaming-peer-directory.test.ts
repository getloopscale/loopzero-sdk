/**
 * B-442: with `loopzero-sdk-memory` installed, `Memory.runDreamingSweep({ directory })` reads and
 * writes the configured directory, not the default store. Offline; `pnpm build` must precede it.
 */
import { access, mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { EmbeddingRuntime } from "../src/internal/memory/embedding-adapter.js";
import {
  resetSdkMemoryPeerCacheForTests,
  type SdkMemoryModule,
  tryLoadSdkMemoryPeer,
} from "../src/internal/memory/sdk-memory-peer-loader.js";
import { appendFactToMarkdown } from "../src/internal/memory/storage/markdown-store.js";
import { stateRoot } from "../src/internal/persistence/paths.js";
import { Memory } from "../src/memory.js";
import { removeTempDirRobust } from "./helpers/temp-workspace.js";

vi.mock("../src/internal/memory/sdk-memory-peer-loader.js", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../src/internal/memory/sdk-memory-peer-loader.js")>();
  return { ...original, tryLoadSdkMemoryPeer: vi.fn() };
});

const stub: EmbeddingRuntime = {
  id: "stub",
  model: "stub",
  dimension: 3,
  async embed(texts) {
    return texts.map((t) => (t.startsWith("alpha") ? [1, 0, 0] : [0, 1, 0]));
  },
  stats: () => ({ cacheHits: 0, cacheMisses: 0, httpCalls: 0, retries: 0 }),
};

const exists = (p: string) =>
  access(p).then(
    () => true,
    () => false,
  );

async function temp(prefix: string): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), prefix));
  onTestFinished(() => removeTempDirRobust(d));
  return d;
}

async function seed(cwd: string, dir?: string): Promise<void> {
  for (const text of ["alpha one", "beta two", "gamma three"]) {
    await appendFactToMarkdown(cwd, { text, kind: "project" }, dir);
  }
}

/**
 * Loaded once, when the file is collected, so the cold import of the built peer is outside every
 * hook's time limit: under a full parallel run it pushed this file's first `beforeEach` past 20 s.
 */
const realPeer = (await import("../../sdk-memory/dist/index.js")) as unknown as SdkMemoryModule;

beforeEach(async () => {
  const peer: SdkMemoryModule = {
    ...realPeer,
    MEMORY_EMBEDDING_ADAPTERS: {
      ollama: { id: "ollama", defaultModel: "stub", transport: "local", create: async () => stub },
    },
  };
  vi.mocked(tryLoadSdkMemoryPeer).mockResolvedValue(peer);
});

afterEach(() => {
  vi.restoreAllMocks();
  resetSdkMemoryPeerCacheForTests();
});

describe("peer dreaming sweep honours memory.directory", () => {
  it("reads facts seeded only in directory, and writes note and diary there", async () => {
    const cwd = await temp("dream-peer-cwd-");
    const directory = await temp("dream-peer-dir-");
    await seed(cwd, directory);
    const r = await Memory.runDreamingSweep({ cwd, directory, embedding: { provider: "ollama" } });
    expect(r.status).toBe("ok");
    expect(r.factsBefore).toBe(3);
    expect(await exists(join(directory, "dream-diary.md"))).toBe(true);
    expect((await readdir(join(directory, "notes"))).length).toBeGreaterThan(0);
    expect(await exists(join(cwd, ".loopzero", "memory"))).toBe(false);
  });

  it("without directory uses the default store under stateRoot", async () => {
    const cwd = await temp("dream-peer-default-");
    await seed(cwd);
    const r = await Memory.runDreamingSweep({ cwd, embedding: { provider: "ollama" } });
    expect(r.status).toBe("ok");
    expect(r.factsBefore).toBe(3);
    const root = join(stateRoot(cwd), "memory");
    expect(await exists(join(root, "dream-diary.md"))).toBe(true);
    expect((await readdir(join(root, "notes"))).length).toBeGreaterThan(0);
  });
});
