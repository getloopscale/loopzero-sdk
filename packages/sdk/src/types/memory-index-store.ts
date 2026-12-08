/**
 * Owner: `internal/memory/` (derived from the import graph, not declared).
 *
 * The pluggable storage seam of the memory index: where `memory_search` keeps the chunks of the
 * markdown memory corpus, their full-text index and their vectors.
 *
 * Without it the index is a SQLite file under the memory root (`.index/memory.sqlite`). A host that
 * keeps its other state in a database passes an implementation as `memory.index.store` (or as
 * `store` to `Memory.openIndex`), for example `PostgresMemoryIndexStore` from
 * `loopzero-storage-postgres`, and no SQLite file is created. The corpus itself, the markdown files,
 * stays where it is: only the derived index moves.
 *
 * The index logic stays in the SDK. A store keeps rows and answers three questions about them: which
 * chunks match a keyword query and how well, which contain a substring, and which vectors are
 * nearest. Hybrid scoring, the CJK fallback, the query-vector cache and the corpus walk are the
 * SDK's, so every store ranks the same way.
 *
 * @public
 */

/**
 * The embedding provider, model and dimension behind the stored vectors. A store that finds a
 * different identity recorded for the memory root drops that root's vectors, so the next sync
 * embeds every chunk again.
 *
 * @public
 */
export interface MemoryIndexEmbeddingIdentity {
  readonly providerId: string;
  readonly model: string;
  readonly dimension: number;
}

/**
 * What the index asks for when it opens.
 *
 * @public
 */
export interface MemoryIndexOpenRequest {
  /**
   * The absolute memory root being indexed. A store keeps the rows of each root apart, so several
   * roots (one per user partition, one per project) can share one database without seeing each
   * other's chunks.
   */
  readonly memoryRoot: string;
  /** Present when the index runs hybrid search; absent for keyword-only search. */
  readonly embedding?: MemoryIndexEmbeddingIdentity;
}

/**
 * One markdown file of the corpus, as the corpus walk hands it to the store.
 *
 * @public
 */
export interface MemoryIndexFile {
  /** Absolute path. The key a later walk compares against. */
  readonly absPath: string;
  /** Path relative to the memory root, used in citations. */
  readonly relPath: string;
  /** SHA-256 of the file content. A file whose hash has not moved is not re-chunked. */
  readonly hash: string;
  readonly mtimeMs: number;
  readonly source: "memory" | "wiki" | "sessions";
}

/**
 * One chunk of a file, with the lines it spans.
 *
 * @public
 */
export interface MemoryIndexChunk {
  readonly startLine: number;
  readonly endLine: number;
  readonly text: string;
  readonly hash: string;
}

/**
 * A stored chunk as a search returns it.
 *
 * @public
 */
export interface MemoryIndexChunkRow {
  /** The store's id for the chunk. Stable until the chunk's file is re-chunked. */
  readonly chunkId: number;
  readonly relPath: string;
  readonly source: "memory" | "wiki" | "sessions";
  readonly startLine: number;
  readonly endLine: number;
  readonly text: string;
}

/**
 * A keyword match with its relevance: BM25 (k1 1.2, b 0.75), zero or more, higher is better. The
 * SDK turns it into the hit's `textScore` as `relevance / (1 + relevance)`.
 *
 * @public
 */
export interface MemoryIndexTextMatch extends MemoryIndexChunkRow {
  readonly relevance: number;
}

/**
 * One nearest-neighbour result: the Euclidean (L2) distance between the query vector and the
 * chunk's vector. Lower is closer.
 *
 * @public
 */
export interface MemoryIndexVectorMatch {
  readonly chunkId: number;
  readonly distance: number;
}

/**
 * The rows of one memory root. Every method may reject: a rejection reaches the caller of
 * `sync` or `search` as it is, except a rejected `textSearch`, which the SDK reports on the
 * diagnostics channel and answers with `substringSearch` instead.
 *
 * @public
 */
export interface MemoryIndexSession {
  /** How many files and chunks the root holds. */
  counts(): Promise<{ files: number; chunks: number }>;
  /** Every indexed file of the root: absolute path to content hash. */
  indexedFiles(): Promise<ReadonlyMap<string, string>>;
  /** Store `file` and replace its chunks (and their vectors) with `chunks`, atomically. */
  replaceFile(file: MemoryIndexFile, chunks: ReadonlyArray<MemoryIndexChunk>): Promise<void>;
  /** Drop a file and its chunks. A path that is not indexed is not an error. */
  removeFile(absPath: string): Promise<void>;
  /**
   * The chunks matching a keyword query, most relevant first, at most `limit`. `query` is what the
   * user typed: words that must all appear, `"quoted phrases"`, `prefix*`, and `OR` / `NOT`
   * between terms. A query with no searchable term resolves to `[]`.
   */
  textSearch(query: string, limit: number): Promise<MemoryIndexTextMatch[]>;
  /**
   * The chunks whose text contains `query` as a substring, ignoring case, at most `limit`. The
   * fallback for scripts a word tokenizer cannot segment (Chinese, Japanese, Korean).
   */
  substringSearch(query: string, limit: number): Promise<MemoryIndexChunkRow[]>;
  /** The chunks with these ids. An id that no longer exists is left out. */
  chunksById(ids: ReadonlyArray<number>): Promise<MemoryIndexChunkRow[]>;
  /** The chunks that have no vector yet. Called only when the session was opened with an embedding. */
  chunksWithoutEmbedding(): Promise<Array<{ chunkId: number; text: string }>>;
  /** Store one vector per chunk, replacing any vector the chunk had. */
  writeEmbeddings(
    rows: ReadonlyArray<{ chunkId: number; vector: ReadonlyArray<number> }>,
  ): Promise<void>;
  /** The `limit` chunks whose vectors are nearest to `vector`, nearest first. */
  nearestChunks(vector: ReadonlyArray<number>, limit: number): Promise<MemoryIndexVectorMatch[]>;
}

/**
 * Where the memory index keeps its rows. One store serves any number of memory roots and agents;
 * the SDK never disposes it.
 *
 * @public
 */
export interface MemoryIndexStore {
  /**
   * Open the rows of one memory root, creating whatever the store needs. With `embedding`, prepare
   * vector storage for that dimension and drop the root's vectors when a different identity was
   * recorded for it.
   */
  openIndex(request: MemoryIndexOpenRequest): Promise<MemoryIndexSession>;
}
