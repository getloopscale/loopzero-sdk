/**
 * The corpus walk: read every markdown file under the memory root, and re-chunk the ones that
 * changed.
 *
 * One of the four concerns that shared `IndexManager`, and the one with the most distinct reason to
 * change — "which files are in the corpus and when is one stale" is a question about the filesystem,
 * not about search or about the schema. It takes a {@link MemoryIndexSession} rather than a
 * database, so it cannot reach past it into SQL, and it walks the same way whichever store holds
 * the index.
 *
 * The staleness test is the content hash, NOT the mtime. mtime is written into `files` for
 * observability; a file touched without being edited must not cost a re-chunk, and a file restored
 * from a backup with an older mtime must not be skipped.
 *
 * Internal module, not part of the public API.
 */

import { readFile, stat } from "node:fs/promises";

import type { MemoryIndexSession } from "../../types/memory-index-store.js";
import { collectMarkdownFiles, sha256 } from "./index-manager-helpers.js";
import { chunkMarkdown } from "./storage/chunk-markdown.js";
import type { MemoryRoot } from "./storage/memory-root.js";

export interface CorpusSyncCounts {
  readonly filesScanned: number;
  readonly filesUpdated: number;
  readonly chunksWritten: number;
}

export async function syncCorpus(
  session: MemoryIndexSession,
  memoryRoot: MemoryRoot,
): Promise<CorpusSyncCounts> {
  const files = await collectMarkdownFiles(memoryRoot);
  const existingByPath = await session.indexedFiles();
  let filesUpdated = 0;
  let chunksWritten = 0;

  for (const entry of files) {
    const raw = await readFile(entry.absolutePath, "utf8");
    const hash = sha256(raw);
    if (existingByPath.get(entry.absolutePath) === hash) continue;

    const stats = await stat(entry.absolutePath);
    const chunks = chunkMarkdown(raw);
    await session.replaceFile(
      {
        absPath: entry.absolutePath,
        relPath: entry.relPath,
        hash,
        mtimeMs: stats.mtimeMs,
        source: entry.source,
      },
      chunks,
    );

    filesUpdated += 1;
    chunksWritten += chunks.length;
  }

  // A file that left the disk must leave the index, or its chunks stay searchable forever.
  const onDisk = new Set(files.map((f) => f.absolutePath));
  for (const path of existingByPath.keys()) {
    if (!onDisk.has(path)) await session.removeFile(path);
  }

  return { filesScanned: files.length, filesUpdated, chunksWritten };
}
