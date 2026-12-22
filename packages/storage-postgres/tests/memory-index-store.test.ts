/**
 * `PostgresMemoryIndexStore` against a real PostgreSQL with pgvector (OC-131): the SDK's memory
 * index (`memory_search`) kept in PostgreSQL, searched the way the SQLite index searches, and no
 * SQLite file created for it.
 *
 * The parity tests open the same corpus twice, once on the SDK's default SQLite index and once on
 * this store, and compare what `search` returns.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { addMemoryFact, listMemoryFacts, Memory, removeMemoryFact } from "loopzero-sdk";
import { IndexManager } from "loopzero-sdk/internal/memory-store";
import { stateRoot } from "loopzero-sdk/persistence";
import { afterAll, describe, expect, it, onTestFinished } from "vitest";

import { PostgresMemoryIndexStore, PostgresStorageError } from "../src/index.js";
import {
  adminQuery,
  dropCreatedSchemas,
  freshSchemaName,
  NO_PG,
  PG_URL,
  UNREACHABLE_URL,
} from "./_postgres.js";

afterAll(dropCreatedSchemas);

const stores: PostgresMemoryIndexStore[] = [];
afterAll(async () => {
  for (const store of stores.splice(0)) await store.dispose();
});

function indexStore(
  extra: { vectorIndex?: "hnsw" | "exact"; schemaName?: string } = {},
): PostgresMemoryIndexStore {
  const store = new PostgresMemoryIndexStore({
    connectionString: PG_URL,
    schemaName: extra.schemaName ?? freshSchemaName("index"),
    ...(extra.vectorIndex === undefined ? {} : { vectorIndex: extra.vectorIndex }),
  });
  stores.push(store);
  return store;
}

const DIMENSION = 32;

/**
 * A deterministic bag-of-words embedder as the SDK's `EmbeddingRuntime` shape, which
 * `IndexManager.open` takes. Each word lands on a dimension picked by a hash, and each text adds a
 * small jitter of its own, so no two chunks sit at exactly the same distance from a query: ties
 * have no defined order in either engine, and a parity test needs one.
 */
function embeddingRuntime(model = "bag-of-words-v1") {
  const embed = (text: string): number[] => {
    const v = [...createHash("sha256").update(text).digest()]
      .slice(0, DIMENSION)
      .map((b) => b / 25500);
    for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
      const dim = createHash("sha256").update(word).digest().readUInt8(0) % DIMENSION;
      v[dim] = (v[dim] ?? 0) + 1;
    }
    const norm = Math.hypot(...v) || 1;
    return v.map((x) => x / norm);
  };
  return {
    id: "bag-of-words",
    model,
    dimension: DIMENSION,
    embed: (texts: string[]) => Promise.resolve(texts.map(embed)),
    stats: () => ({ cacheHits: 0, cacheMisses: 0, httpCalls: 0, retries: 0 }),
  };
}

const CORPUS: Readonly<Record<string, string>> = {
  "MEMORY.md":
    "# Memory\n\n## Facts\n\n- The user likes pour-over coffee.\n- The magic-number is 8675309.\n" +
    "- The deploy script restarts the workers.\n",
  "deploys.md": "# Deploys\n\ndeploy the deploy pipeline after each deploy\n",
  "diary.md":
    "# Diary\n\nwe talked about cats, dogs, the weather, lunch plans, a book club, the garden, " +
    "a long walk, and once a deploy, then many other unrelated topics until the evening\n",
  "notes/vehicles.md": "# Vehicles\n\nThe automobile needs new tyres before winter.\n",
  "notes/cjk.md": "# 記録\n\n記憶はマークダウンに保存される。\n",
  "wiki/espresso.md": "# Espresso\n\nAn espresso is pulled at nine bar.\n",
};

const QUERIES = [
  "deploy",
  "deploy script",
  "coffee",
  "magic-number",
  "depl*",
  "workers OR tyres",
  "deploy NOT pipeline",
  "記憶",
  "car",
  "nothing-matches-this",
] as const;

// Memory lives under the user-level state root, keyed by the project path. A home of its own keeps
// these files out of the real `~/.loopzero` and lets each workspace's cwd pick its own directory.
const previousHome = process.env.LOOPZERO_HOME;
const home = await mkdtemp(join(tmpdir(), "pg-memory-home-"));
process.env.LOOPZERO_HOME = home;
afterAll(async () => {
  if (previousHome === undefined) delete process.env.LOOPZERO_HOME;
  else process.env.LOOPZERO_HOME = previousHome;
  await rm(home, { recursive: true, force: true });
});

/** Where the SDK reads a project's memory files: `<stateRoot(cwd)>/memory`. */
function memoryDir(cwd: string): string {
  return join(stateRoot(cwd), "memory");
}

async function workspace(files: Readonly<Record<string, string>> = CORPUS): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), "pg-memory-index-"));
  onTestFinished(() => rm(cwd, { recursive: true, force: true }));
  const root = memoryDir(cwd);
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(join(root, rel, ".."), { recursive: true });
    await writeFile(join(root, rel), text);
  }
  return cwd;
}

function sqliteIndexPath(cwd: string): string {
  return join(memoryDir(cwd), ".index", "memory.sqlite");
}

type Hits = Awaited<ReturnType<IndexManager["search"]>>;

/** What a hit says, with scores rounded so float32 and float64 arithmetic compare equal. */
function shape(hits: Hits) {
  return hits.map((h) => ({
    citation: h.citation,
    source: h.source,
    snippet: h.snippet,
    score: Number(h.score.toFixed(5)),
    textScore: Number(h.textScore.toFixed(5)),
    vectorScore: h.vectorScore === undefined ? undefined : Number(h.vectorScore.toFixed(5)),
  }));
}

async function searchAll(index: IndexManager): Promise<Record<string, ReturnType<typeof shape>>> {
  await index.sync();
  const out: Record<string, ReturnType<typeof shape>> = {};
  for (const query of QUERIES) out[query] = shape(await index.search(query, { maxResults: 5 }));
  return out;
}

describe.skipIf(NO_PG)("PostgresMemoryIndexStore: search parity with the SQLite index", () => {
  it("returns the same keyword hits, in the same order and with the same scores", async () => {
    const sqliteCwd = await workspace();
    const pgCwd = await workspace();
    const sqlite = await IndexManager.open({ cwd: sqliteCwd });
    const postgres = await IndexManager.open({ cwd: pgCwd, store: indexStore() });
    onTestFinished(() => sqlite.close());

    const expected = await searchAll(sqlite);
    const actual = await searchAll(postgres);

    expect(expected.deploy?.length, "the fixture must exercise ranking").toBeGreaterThan(1);
    expect(actual).toEqual(expected);
  });

  it("returns the same hybrid hits when both indexes embed with the same model", async () => {
    const sqliteCwd = await workspace();
    const pgCwd = await workspace();
    const sqlite = await IndexManager.open({ cwd: sqliteCwd, embedding: embeddingRuntime() });
    const postgres = await IndexManager.open({
      cwd: pgCwd,
      embedding: embeddingRuntime(),
      store: indexStore({ vectorIndex: "exact" }),
    });
    onTestFinished(() => sqlite.close());

    const expected = await searchAll(sqlite);
    const actual = await searchAll(postgres);

    expect(
      expected.car?.some((hit) => hit.textScore === 0 && (hit.vectorScore ?? 0) > 0),
      "the fixture must exercise hits only the vector half finds",
    ).toBe(true);
    expect(actual).toEqual(expected);
  });

  it("finds the same nearest chunks through the HNSW index as by an exact scan", async () => {
    const cwd = await workspace();
    const exact = await IndexManager.open({
      cwd,
      embedding: embeddingRuntime(),
      store: indexStore({ vectorIndex: "exact" }),
    });
    const hnsw = await IndexManager.open({
      cwd,
      embedding: embeddingRuntime(),
      store: indexStore({ vectorIndex: "hnsw" }),
    });

    expect(await searchAll(hnsw)).toEqual(await searchAll(exact));
  });

  it("reports the same status counts as the SQLite index after a sync", async () => {
    const sqlite = await IndexManager.open({ cwd: await workspace() });
    const postgres = await IndexManager.open({ cwd: await workspace(), store: indexStore() });
    onTestFinished(() => sqlite.close());
    await sqlite.sync();
    await postgres.sync();

    const { lastSyncMs: _a, ...sqliteStatus } = sqlite.status();
    const { lastSyncMs: _b, ...postgresStatus } = postgres.status();

    expect(postgresStatus).toEqual(sqliteStatus);
  });
});

describe.skipIf(NO_PG)("PostgresMemoryIndexStore: where the index lives", () => {
  it("creates no SQLite file when Memory.openIndex is given the store", async () => {
    const cwd = await workspace();
    const index = await Memory.openIndex({ cwd, store: indexStore() });

    await index.sync();
    const hits = await index.search("deploy");

    expect(hits[0]?.citation).toMatch(/^deploys\.md:/);
    expect(existsSync(sqliteIndexPath(cwd))).toBe(false);
    expect(existsSync(join(memoryDir(cwd), ".index"))).toBe(false);
  });

  it("keeps the chunks in the store's schema", async () => {
    const schemaName = freshSchemaName("index_rows");
    const cwd = await workspace();
    const index = await IndexManager.open({ cwd, store: indexStore({ schemaName }) });

    const result = await index.sync();
    const { rows } = await adminQuery(
      `SELECT count(*)::int AS n FROM "${schemaName}".memory_index_chunks`,
    );

    expect(rows[0]?.n).toBe(result.chunksWritten);
    expect(result.chunksWritten).toBeGreaterThan(0);
  });

  it("reopens an index another process synced, with its counts", async () => {
    const schemaName = freshSchemaName("index_reopen");
    const cwd = await workspace();
    const first = await IndexManager.open({ cwd, store: indexStore({ schemaName }) });
    await first.sync();

    const second = await IndexManager.open({ cwd, store: indexStore({ schemaName }) });

    expect(second.status().filesIndexed).toBe(Object.keys(CORPUS).length);
    expect((await second.search("espresso"))[0]?.source).toBe("wiki");
  });

  it("keeps two memory roots in one schema apart", async () => {
    const store = indexStore();
    const alpha = await IndexManager.open({
      cwd: await workspace({ "a.md": "alpha only\n" }),
      store,
    });
    const beta = await IndexManager.open({
      cwd: await workspace({ "b.md": "beta only\n" }),
      store,
    });
    await alpha.sync();
    await beta.sync();

    expect(await alpha.search("beta")).toEqual([]);
    expect((await alpha.search("alpha")).map((h) => h.path)).toEqual(["a.md"]);
  });
});

describe.skipIf(NO_PG)("PostgresMemoryIndexStore: keeping the index current", () => {
  it("re-chunks a changed file and drops a deleted one on the next sync", async () => {
    const cwd = await workspace({ "a.md": "old fact one\n", "b.md": "goes away soon\n" });
    const index = await IndexManager.open({ cwd, store: indexStore() });
    await index.sync();
    await writeFile(join(memoryDir(cwd), "a.md"), "new fact two\n");
    await rm(join(memoryDir(cwd), "b.md"));

    const result = await index.sync();

    expect(result.filesUpdated).toBe(1);
    expect(await index.search("old")).toEqual([]);
    expect(await index.search("away")).toEqual([]);
    expect((await index.search("new fact")).map((h) => h.path)).toEqual(["a.md"]);
  });

  it("skips files whose content did not change", async () => {
    const index = await IndexManager.open({ cwd: await workspace(), store: indexStore() });
    await index.sync();

    const again = await index.sync();

    expect(again.filesUpdated).toBe(0);
    expect(again.chunksWritten).toBe(0);
  });

  it("embeds only chunks that have no vector yet", async () => {
    const index = await IndexManager.open({
      cwd: await workspace(),
      embedding: embeddingRuntime(),
      store: indexStore(),
    });
    const first = await index.sync();

    const second = await index.sync();

    expect(first.chunksEmbedded).toBeGreaterThan(0);
    expect(second.chunksEmbedded).toBe(0);
  });

  it("drops the root's vectors when the embedding model changes, so the next sync re-embeds", async () => {
    const schemaName = freshSchemaName("index_identity");
    const cwd = await workspace();
    const first = await IndexManager.open({
      cwd,
      embedding: embeddingRuntime("model-a"),
      store: indexStore({ schemaName }),
    });
    const embedded = (await first.sync()).chunksEmbedded;

    const second = await IndexManager.open({
      cwd,
      embedding: embeddingRuntime("model-b"),
      store: indexStore({ schemaName }),
    });

    expect((await second.sync()).chunksEmbedded).toBe(embedded);
  });

  it("addMemoryFact indexes the new fact in the store given in settings", async () => {
    const store = indexStore();
    const cwd = await workspace({});
    const index = await IndexManager.open({ cwd, store });
    await index.sync();

    await addMemoryFact(cwd, "The release train leaves on Thursdays.", { index: { store } });

    expect((await index.search("thursdays")).length).toBeGreaterThan(0);
    expect(existsSync(sqliteIndexPath(cwd))).toBe(false);
  });

  it("removeMemoryFact drops the fact from the store given in settings", async () => {
    const store = indexStore();
    const cwd = await workspace({});
    const index = await IndexManager.open({ cwd, store });
    await addMemoryFact(cwd, "The release train leaves on Thursdays.", { index: { store } });
    const [fact] = await listMemoryFacts(cwd, { index: { store } });

    const removed = await removeMemoryFact(cwd, fact?.id ?? "", { index: { store } });

    expect(removed).toBe(true);
    expect(await index.search("thursdays")).toEqual([]);
  });
});

describe.skipIf(NO_PG)("PostgresMemoryIndexStore: failures", () => {
  it("refuses a vector of the wrong dimension with a typed error", async () => {
    const store = indexStore();
    const session = await store.openIndex({
      memoryRoot: "/tmp/wrong-dimension-root",
      embedding: { providerId: "p", model: "m", dimension: 4 },
    });

    await expect(session.writeEmbeddings([{ chunkId: 1, vector: [1, 2, 3] }])).rejects.toThrow(
      PostgresStorageError,
    );
    await expect(session.writeEmbeddings([{ chunkId: 1, vector: [1, 2, 3] }])).rejects.toThrow(
      /expected 4 finite numbers/,
    );
  });
});

describe("PostgresMemoryIndexStore: options and connection", () => {
  it("names the operation when the server cannot be reached", async () => {
    const store = new PostgresMemoryIndexStore({ connectionString: UNREACHABLE_URL });
    stores.push(store);

    const failure = await store.openIndex({ memoryRoot: "/tmp/root" }).catch((err: unknown) => err);

    expect(failure).toBeInstanceOf(PostgresStorageError);
    expect((failure as PostgresStorageError).isRetryable).toBe(true);
  });

  it("refuses an unknown vectorIndex value", () => {
    expect(
      () =>
        new PostgresMemoryIndexStore({
          connectionString: UNREACHABLE_URL,
          vectorIndex: "ivfflat" as never,
        }),
    ).toThrow(/vectorIndex must be "hnsw" or "exact"/);
  });

  it("refuses an efSearch outside 1..1000", () => {
    expect(
      () => new PostgresMemoryIndexStore({ connectionString: UNREACHABLE_URL, efSearch: 0 }),
    ).toThrow(/efSearch must be an integer from 1 to 1000/);
  });

  it("refuses an empty memory root before connecting", async () => {
    const store = new PostgresMemoryIndexStore({ connectionString: UNREACHABLE_URL });
    stores.push(store);

    await expect(store.openIndex({ memoryRoot: "  " })).rejects.toThrow(/non-empty memoryRoot/);
  });
});
