import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VectorStoreError } from "loopzero-sdk";
import { afterEach, describe, expect, it } from "vitest";
import { createInMemoryVectorStore } from "../src/index.js";
import { createLanceVectorStore } from "../src/lancedb.js";
import { describeVectorStore } from "./vector-store-contract.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "rag-lance-"));
  dirs.push(dir);
  return dir;
}

/** A store directory that already lists `count` tables, all named to sort before "zzz". */
async function tablesBefore(count: number): Promise<string> {
  const dir = await tempDir();
  const names = Array.from({ length: count }, (_, i) => `a${String(i).padStart(5, "0")}.lance`);
  await Promise.all(names.map((name) => mkdir(join(dir, name))));
  return dir;
}

describeVectorStore("memory", async () => createInMemoryVectorStore());
describeVectorStore("LanceDB", async () => createLanceVectorStore({ uri: await tempDir() }));

describe("createLanceVectorStore", () => {
  it("finds what another store wrote to the same directory", async () => {
    const uri = await tempDir();
    await createLanceVectorStore({ uri }).upsert("docs", [{ id: "a", vector: [1, 0], text: "a" }]);

    const matches = await createLanceVectorStore({ uri }).query("docs", { vector: [1, 0] });

    expect(matches.map(({ id }) => id)).toEqual(["a"]);
  });

  it("keeps an index named like a path inside its directory", async () => {
    const parent = await tempDir();
    const uri = join(parent, "store");
    const store = createLanceVectorStore({ uri });

    await store.upsert("../up", [{ id: "a", vector: [1, 0], text: "a" }]);

    expect(await readdir(parent)).toEqual(["store"]);
    expect((await store.query("../up", { vector: [1, 0] })).map(({ id }) => id)).toEqual(["a"]);
    expect(await store.query("up", { vector: [1, 0] })).toEqual([]);
  });

  it("keeps an index name of up to 128 characters as its table name", async () => {
    const dir = await tempDir();
    const store = createLanceVectorStore({ uri: dir });

    await store.upsert("i".repeat(128), [{ id: "a", vector: [1, 0], text: "a" }]);

    expect(await readdir(dir)).toContain(`${"i".repeat(128)}.lance`);
  });

  it.each([129, 200, 300])("stores and finds an index named with %i characters", async (length) => {
    const store = createLanceVectorStore({ uri: await tempDir() });
    const index = "i".repeat(length);

    await store.upsert(index, [{ id: "a", vector: [1, 0], text: "a" }]);

    expect((await store.query(index, { vector: [1, 0] })).map((match) => match.id)).toEqual(["a"]);
  });

  it("finds an index that sorts after the first 10,000 tables", async () => {
    // LanceDB lists an empty `.lance` directory as a table, so these stand in for 10,000 indexes
    // whose names sort before "zzz".
    const dir = await tablesBefore(10_000);
    const store = createLanceVectorStore({ uri: dir });
    await store.upsert("zzz", [{ id: "a", vector: [1, 0], text: "a" }]);

    await store.upsert("zzz", [{ id: "b", vector: [0, 1], text: "b" }]);

    expect((await store.query("zzz", { vector: [1, 0] })).map((match) => match.id)).toEqual([
      "a",
      "b",
    ]);
  }, 60_000);

  it("drops an index that sorts after the first 10,000 tables", async () => {
    const dir = await tablesBefore(10_000);
    const store = createLanceVectorStore({ uri: dir });
    await store.upsert("zzz", [{ id: "a", vector: [1, 0], text: "a" }]);

    await store.deleteIndex("zzz");

    expect(await readdir(dir)).not.toContain("zzz.lance");
  }, 60_000);

  it("reports an engine failure as a VectorStoreError that names the call", async () => {
    // A file where the store directory should be: LanceDB cannot create a table under it.
    const store = createLanceVectorStore({ uri: "/dev/null/store" });

    const error = await store.upsert("docs", [{ id: "a", vector: [1, 0], text: "a" }]).then(
      () => undefined,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(VectorStoreError);
    expect(error).toMatchObject({
      backend: "lancedb",
      operation: "upsert",
      index: "docs",
      isRetryable: false,
    });
    expect((error as Error).cause).toBeDefined();
  });
});
