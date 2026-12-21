/**
 * The text half of the memory index ranks a stronger keyword match above a weaker one.
 *
 * FTS5's `bm25()` is negative and more negative means more relevant. The index used to normalise it
 * as `1 / (1 + |bm25|)`, which gives the weakest match the highest score, so a chunk that mentions
 * the query once inside a long paragraph outranked a chunk about the query.
 */
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, onTestFinished } from "vitest";

import { IndexManager } from "../../src/internal/memory/index-manager.js";
import { stateRoot } from "../../src/internal/persistence/paths.js";
import { removeTempDirRobust } from "../helpers/temp-workspace.js";

let manager: IndexManager | undefined;

afterEach(() => {
  manager?.close();
  manager = undefined;
});

async function corpus(): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), "loopzero-index-ranking-"));
  onTestFinished(() => removeTempDirRobust(cwd));
  const root = join(stateRoot(cwd), "memory");
  await mkdir(root, { recursive: true });
  await writeFile(
    join(root, "deploys.md"),
    "# Deploys\n\ndeploy the deploy pipeline after each deploy\n",
  );
  await writeFile(
    join(root, "diary.md"),
    "# Diary\n\nwe talked about cats, dogs, the weather, lunch plans, a book club, the garden, " +
      "a long walk, and once a deploy, then many other unrelated topics until the evening\n",
  );
  await writeFile(join(root, "other.md"), "# Other\n\nnothing to see here\n");
  return cwd;
}

describe("memory index text ranking", () => {
  it("ranks the chunk that is about the query above the one that mentions it in passing", async () => {
    manager = await IndexManager.open({ cwd: await corpus() });
    await manager.sync();

    const hits = await manager.search("deploy");

    expect(hits.map((h) => h.path)).toEqual(["deploys.md", "diary.md"]);
    expect(hits[0]?.textScore).toBeGreaterThan(hits[1]?.textScore ?? 1);
    for (const hit of hits) {
      expect(hit.textScore).toBeGreaterThan(0);
      expect(hit.textScore).toBeLessThan(1);
    }
  });
});
