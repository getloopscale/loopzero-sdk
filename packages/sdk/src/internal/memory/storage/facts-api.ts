import { existsSync } from "node:fs";

import type { MemoryIndexSession, MemoryIndexStore } from "../../../types/memory-index-store.js";
import { syncCorpus } from "../corpus-sync.js";
import { defaultIndexPath, openMemoryDb } from "../index-db.js";
import { appendFactToMarkdown } from "./markdown-store.js";
import { type FactEntryInfo, listFactEntries, removeFactEntry } from "./memory-fact-entries.js";
import { type MemoryLocationConfig, memoryIndexRoot, resolveMemoryRoot } from "./memory-root.js";
import { SqliteIndexSession } from "./sqlite-index-session.js";

export { type FactEntryInfo, listFactEntries };

/** The location settings plus the index store, when the caller keeps the index outside SQLite. */
export type FactsApiConfig = MemoryLocationConfig & { index?: { store?: MemoryIndexStore } };

/**
 * Run `body` against the search index of the write root: the configured store when there is one,
 * else the SQLite file. No SQLite file means no index to keep current, and nothing runs.
 */
async function withWriteRootIndex(
  cwd: string,
  config: FactsApiConfig | undefined,
  body: (session: MemoryIndexSession) => Promise<void>,
): Promise<void> {
  const writeRoot = resolveMemoryRoot(cwd, config);
  const store = config?.index?.store;
  if (store !== undefined) {
    await body(await store.openIndex({ memoryRoot: writeRoot }));
    return;
  }
  const filePath = defaultIndexPath(memoryIndexRoot(cwd, writeRoot));
  if (!existsSync(filePath)) return;
  const session = new SqliteIndexSession(await openMemoryDb({ filePath }));
  try {
    await body(session);
  } finally {
    session.close();
  }
}

/**
 * Drop the search index's rows for the changed files. Runs under the store's mutex before the
 * entry is removed, so a failure leaves the entry in place and the removal can be retried.
 */
async function forgetIndexedFiles(
  cwd: string,
  paths: ReadonlyArray<string>,
  config?: FactsApiConfig,
): Promise<void> {
  await withWriteRootIndex(cwd, config, async (session) => {
    for (const p of paths) await session.removeFile(p);
  });
}

/** Drop an entry's index rows, then remove it, in one critical section. */
export async function removeFactAndForget(
  cwd: string,
  id: string,
  config?: FactsApiConfig,
): Promise<boolean> {
  const touched = await removeFactEntry(cwd, id, config, (paths) =>
    forgetIndexedFiles(cwd, paths, config),
  );
  if (touched.length === 0) return false;
  await reindexMemoryDir(cwd, config);
  return true;
}

/**
 * Re-walk the write root so the edited `MEMORY.md` is indexed again without the removed fact; its
 * other facts must stay recallable. Files that left the disk are dropped by the same walk.
 */
async function reindexMemoryDir(cwd: string, config?: FactsApiConfig): Promise<void> {
  const writeRoot = resolveMemoryRoot(cwd, config);
  await withWriteRootIndex(cwd, config, async (session) => {
    await syncCorpus(session, writeRoot);
  });
}

/** Append a fact to the write root for `config` (honours `directory`, `userId`, `maxFacts`). */
export async function addFact(
  cwd: string,
  text: string,
  config?: FactsApiConfig & { maxFacts?: number },
): Promise<void> {
  await appendFactToMarkdown(
    cwd,
    { text },
    resolveMemoryRoot(cwd, config),
    config?.maxFacts === undefined ? {} : { maxFacts: config.maxFacts },
  );
  await reindexMemoryDir(cwd, config);
}
