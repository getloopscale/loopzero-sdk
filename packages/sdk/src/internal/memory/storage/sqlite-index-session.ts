/**
 * The default {@link MemoryIndexSession}: the SQLite file under the memory root, FTS5 for keywords
 * and sqlite-vec for vectors.
 *
 * `IndexManager` talks to every store through the session port, so this class is where the SQLite
 * specifics live: the FTS5 query sanitizer, `bm25()`, the LIKE escape, the vec0 table and the
 * embedding identity in `meta`. It answers synchronously and wraps the answers in promises; the
 * port is async because a networked store cannot be anything else.
 *
 * Internal module, not part of the public API.
 */

import type {
  MemoryIndexChunk,
  MemoryIndexChunkRow,
  MemoryIndexEmbeddingIdentity,
  MemoryIndexFile,
  MemoryIndexSession,
  MemoryIndexTextMatch,
  MemoryIndexVectorMatch,
} from "../../../types/memory-index-store.js";
import { sanitizeFts5Query } from "../../persistence/fts5-sanitize.js";
import { escapeLikePattern } from "../escape-like-pattern.js";
import type { MemoryDb } from "../index-db.js";
import { MemoryIndexRepository } from "../index-repository.js";
import { loadSqliteVecExtension } from "../sqlite-vec-loader.js";
import {
  createVectorIndex,
  dropVectorIndex,
  identityMatches,
  readEmbeddingIdentity,
  upsertEmbedding,
  vectorSearch,
  writeEmbeddingIdentity,
} from "../vec-index.js";

function chunkRow(row: Record<string, unknown>): MemoryIndexChunkRow {
  return {
    chunkId: Number(row.id),
    relPath: String(row.rel_path ?? ""),
    source: String(row.source) as MemoryIndexChunkRow["source"],
    startLine: Number(row.start_line ?? 0),
    endLine: Number(row.end_line ?? 0),
    text: String(row.text ?? ""),
  };
}

export class SqliteIndexSession implements MemoryIndexSession {
  private readonly repo: MemoryIndexRepository;

  constructor(private readonly db: MemoryDb) {
    this.repo = new MemoryIndexRepository(db);
  }

  /**
   * Load sqlite-vec and make the vector table match `identity`: a different provider, model or
   * dimension drops the table so the next sync embeds every chunk again (EC-1).
   */
  async enableVectors(identity: MemoryIndexEmbeddingIdentity): Promise<void> {
    await loadSqliteVecExtension(this.db);
    const persisted = readEmbeddingIdentity(this.db);
    if (persisted !== undefined && !identityMatches(persisted, identity)) dropVectorIndex(this.db);
    createVectorIndex(this.db, identity.dimension);
    writeEmbeddingIdentity(this.db, { ...identity });
  }

  /** The counts, synchronously: SQLite can answer `status()` live. */
  countsNow(): { files: number; chunks: number } {
    return this.repo.counts();
  }

  counts(): Promise<{ files: number; chunks: number }> {
    return Promise.resolve(this.countsNow());
  }

  indexedFiles(): Promise<ReadonlyMap<string, string>> {
    const rows = this.repo.filesByPath();
    return Promise.resolve(new Map([...rows].map(([path, row]) => [path, row.hash])));
  }

  replaceFile(file: MemoryIndexFile, chunks: ReadonlyArray<MemoryIndexChunk>): Promise<void> {
    const fileId = this.repo.upsertFile(file);
    this.repo.deleteChunksForFile(fileId);
    for (const chunk of chunks) this.repo.insertChunk({ fileId, ...chunk });
    return Promise.resolve();
  }

  removeFile(absPath: string): Promise<void> {
    this.repo.deleteFileByPath(absPath);
    return Promise.resolve();
  }

  /**
   * FTS5 match ordered by `bm25()`. FTS5 reports bm25 as a negative number, more negative meaning
   * more relevant, so the relevance is its magnitude. Rejects on an FTS5 error (a CJK query the
   * tokenizer cannot parse, a missing table): the caller decides what that means.
   */
  textSearch(query: string, limit: number): Promise<MemoryIndexTextMatch[]> {
    const sanitized = sanitizeFts5Query(query);
    // EC-3: `MATCH ''` errors inside FTS5 on some SQLite versions.
    if (sanitized.length === 0) return Promise.resolve([]);
    try {
      const rows = this.repo.ftsRows(sanitized, limit);
      return Promise.resolve(
        rows.map((row) => ({ ...chunkRow(row), relevance: Math.abs(Number(row.bm25_score ?? 0)) })),
      );
    } catch (err) {
      return Promise.reject(err);
    }
  }

  substringSearch(query: string, limit: number): Promise<MemoryIndexChunkRow[]> {
    return Promise.resolve(this.repo.likeRows(escapeLikePattern(query), limit).map(chunkRow));
  }

  chunksById(ids: ReadonlyArray<number>): Promise<MemoryIndexChunkRow[]> {
    return Promise.resolve(this.repo.chunkRowsByIds(ids).map(chunkRow));
  }

  chunksWithoutEmbedding(): Promise<Array<{ chunkId: number; text: string }>> {
    const rows = this.db
      .prepare(
        `SELECT chunks.id as id, chunks.text as text
         FROM chunks
         LEFT JOIN embeddings ON embeddings.chunk_id = chunks.id
         WHERE embeddings.chunk_id IS NULL`,
      )
      .all();
    return Promise.resolve(
      rows.map((row) => ({ chunkId: Number(row.id), text: String(row.text ?? "") })),
    );
  }

  writeEmbeddings(
    rows: ReadonlyArray<{ chunkId: number; vector: ReadonlyArray<number> }>,
  ): Promise<void> {
    for (const row of rows) upsertEmbedding(this.db, row.chunkId, row.vector);
    return Promise.resolve();
  }

  nearestChunks(vector: ReadonlyArray<number>, limit: number): Promise<MemoryIndexVectorMatch[]> {
    return Promise.resolve(
      vectorSearch(this.db, vector, limit).map((row) => ({
        chunkId: row.chunk_id,
        distance: row.distance,
      })),
    );
  }

  close(): void {
    this.repo.close();
  }
}
