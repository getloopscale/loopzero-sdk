/**
 * Rules every `VectorStore` backend applies the same way, for the packages that implement one
 * over a search engine: the dimension check, which record of a batch wins, and how metadata is
 * matched by a filter.
 *
 * Filters work on metadata pairs. Each `key: value` of a record becomes one string,
 * `JSON.stringify([key, value])`, kept in a string-array field the engine can match exactly. The
 * JSON keeps the value's type, so `2024` and `"2024"` are different pairs, and a key with a quote or
 * a dot needs no escaping in any engine. A filter becomes one "any of these pairs" condition per
 * key, all of them required.
 *
 * @public
 */

import { createHash } from "node:crypto";

import { ConfigurationError } from "./errors.js";
import { LoopZeroAgentError } from "./errors-base.js";
import type { VectorFilter, VectorMetadataValue, VectorRecord } from "./types/vector-store.js";

/** How many matches `query` returns when the query names no `limit`. @public */
export const DEFAULT_VECTOR_QUERY_LIMIT = 10;

/**
 * Throws `ConfigurationError` unless `vector` has `expected` finite numbers (`vector_dimension_mismatch`)
 * and at least one of them is not zero (`vector_zero`): a zero vector has no direction, so its cosine
 * with anything is undefined. Check every record of a batch, and the query vector, before writing or
 * searching.
 *
 * @public
 */
export function checkVectorDimension(
  index: string,
  expected: number,
  vector: readonly number[],
): void {
  if (vector.length !== expected || expected <= 0 || !vector.every(Number.isFinite)) {
    throw new ConfigurationError(
      `vector index ${index} takes ${String(expected)} finite numbers, got ${String(vector.length)}`,
      { code: "vector_dimension_mismatch" },
    );
  }
  if (vector.every((value) => value === 0)) {
    throw new ConfigurationError(
      `vector index ${index}: a zero vector has no direction, so it has no cosine similarity`,
      { code: "vector_zero" },
    );
  }
}

/** The characters an engine-safe index name keeps: lowercase ASCII letters, digits, `_` and `-`. */
const SAFE_INDEX_NAME = /^[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?$/;

/** Options of {@link vectorIndexName}. @public */
export interface VectorIndexNameOptions {
  /** Put before every name. It has to give names `keep` takes, or the call throws. */
  readonly prefix?: string;
  /** The engine's shortest name. Default 1. */
  readonly minLength?: number;
  /** The engine's longest name, prefix included. Default 255. */
  readonly maxLength?: number;
  /**
   * The names the engine takes as they are, prefix included. A name that matches stays itself, so
   * data written under it before is still found. Default: lowercase ASCII letters, digits, `_` and
   * `-`, starting and ending with a letter or digit.
   */
  readonly keep?: RegExp;
}

/**
 * The shape every mapped name has after the prefix: a 12 hex hash, alone or after a readable part.
 * A name with this shape is mapped too, even when the engine takes it, so a kept name can never be
 * the mapped name of another one (#219).
 */
const MAPPED_SHAPE = /(?:^|-)[0-9a-f]{12}$/;

/**
 * The name to give the engine for the index `index`, so that any string works as an index name on
 * an engine with naming rules (lower case only, no `:` or `/`, at least three characters...).
 *
 * `prefix + index` is kept as it is when it matches `keep` (by default lowercase ASCII letters,
 * digits, `_` and `-`, starting and ending with a letter or digit), fits the lengths, and does not
 * end in a 12 hex hash the way a mapped name does. Any other index becomes a readable part of it
 * followed by a 12 hex hash of the index, so a kept name never equals a mapped one, and two mapped
 * names share an engine name only if their hashes collide. The same index always gives the same
 * engine name.
 *
 * Throws `ConfigurationError` (`vector_index_prefix_invalid`) when the prefix makes a name `keep`
 * refuses.
 *
 * @public
 */
export function vectorIndexName(index: string, options: VectorIndexNameOptions = {}): string {
  const prefix = options.prefix ?? "";
  const minLength = options.minLength ?? 1;
  const maxLength = options.maxLength ?? 255;
  const whole = `${prefix}${index}`;
  const keep = options.keep ?? SAFE_INDEX_NAME;
  if (
    keep.test(whole) &&
    whole.length >= minLength &&
    whole.length <= maxLength &&
    !MAPPED_SHAPE.test(index)
  ) {
    return whole;
  }
  const hash = createHash("sha256").update(index).digest("hex").slice(0, 12);
  const readable = index
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const room = maxLength - prefix.length - hash.length - 1;
  const head = readable.slice(0, Math.max(0, room)).replace(/-+$/, "");
  const name = head === "" ? `${prefix}${hash}` : `${prefix}${head}-${hash}`;
  if (name.length > maxLength || !keep.test(name)) {
    throw new ConfigurationError(
      `vector index prefix ${JSON.stringify(prefix)} does not make a name the engine takes within ${String(maxLength)} characters`,
      { code: "vector_index_prefix_invalid" },
    );
  }
  return name;
}

/**
 * The batch with one record per id, the last one given for each, in the order of their last
 * appearance. Engines disagree on which duplicate a single request keeps; the contract says the last.
 *
 * @public
 */
export function lastRecordPerId(records: readonly VectorRecord[]): VectorRecord[] {
  const byId = new Map<string, VectorRecord>();
  for (const record of records) {
    byId.delete(record.id);
    byId.set(record.id, record);
  }
  return [...byId.values()];
}

/** One metadata pair as the string a backend stores and matches. @public */
export function vectorMetadataPair(key: string, value: VectorMetadataValue): string {
  return JSON.stringify([key, value]);
}

/** Every pair of a record's metadata, for the string-array field a backend filters on. @public */
export function vectorMetadataPairs(
  metadata: Readonly<Record<string, VectorMetadataValue>> | undefined,
): string[] {
  return Object.entries(metadata ?? {}).map(([key, value]) => vectorMetadataPair(key, value));
}

/**
 * A filter as conditions on the pairs field: each inner list is "the record has any of these
 * pairs", and a record has to meet every list. `undefined` means the filter matches no record (a key
 * with an empty list), so the backend returns `[]` without asking the engine. An absent or empty
 * filter gives `[]`, no condition.
 *
 * @public
 */
export function vectorFilterPairs(filter: VectorFilter | undefined): string[][] | undefined {
  const conditions: string[][] = [];
  for (const [key, wanted] of Object.entries(filter ?? {})) {
    const values = [wanted].flat();
    if (values.length === 0) return undefined;
    conditions.push(values.map((value) => vectorMetadataPair(key, value)));
  }
  return conditions;
}

/**
 * Cosine similarity, from -1 to 1, from an engine's own score where the engine reports distance or
 * a rescaled similarity instead. Each backend states which form its engine uses.
 *
 * @public
 */
export const cosineFrom = {
  /** Engines that report `1 - cosine` (cosine distance). */
  distance: (distance: number): number => 1 - distance,
  /** Engines that report `(1 + cosine) / 2`, so scores stay positive. */
  halfShifted: (score: number): number => score * 2 - 1,
} as const;

/** The `VectorStore` method that failed, carried on {@link VectorStoreError}. @public */
export type VectorStoreOperation = "upsert" | "query" | "delete" | "deleteIndex";

const TRANSIENT_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EPIPE",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_HEADERS_TIMEOUT",
]);
const TRANSIENT_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const TRANSIENT_NAMES = new Set(["ConnectionError", "TimeoutError", "NoLivingConnectionsError"]);

/**
 * True when `error`, or an error in its `cause` chain, is a failure the same call can get past
 * once the server is reachable again: a refused or dropped connection, a timeout, or an HTTP
 * status of 408, 429 or 5xx.
 *
 * @public
 */
export function isTransientFailure(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && typeof current === "object" && current !== null; depth += 1) {
    if (isTransientLink(current)) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/** One error of a cause chain, read by its code, its class name or its HTTP status. */
function isTransientLink(link: object): boolean {
  const { code, name, status, statusCode, meta } = link as {
    code?: unknown;
    name?: unknown;
    status?: unknown;
    statusCode?: unknown;
    meta?: { statusCode?: unknown };
  };
  if (typeof code === "string" && TRANSIENT_CODES.has(code)) return true;
  if (typeof name === "string" && TRANSIENT_NAMES.has(name)) return true;
  return [status, statusCode, meta?.statusCode].some(
    (value) => typeof value === "number" && TRANSIENT_STATUSES.has(value),
  );
}

/**
 * A call a `VectorStore` made to its engine failed. The engine's error is the `cause`;
 * `isRetryable` says whether the same call can succeed once the server is back
 * ({@link isTransientFailure}). When the engine refused part of a batch, `refusedIds` names the
 * records it refused; the others of that batch may be written.
 *
 * @public
 */
export class VectorStoreError extends LoopZeroAgentError {
  override readonly name: string = "VectorStoreError";
  /** The ids of the records the engine refused, when it refused part of a batch. */
  readonly refusedIds?: readonly string[];

  constructor(
    /** The engine, as a short name such as `"qdrant"`. */
    readonly backend: string,
    readonly operation: VectorStoreOperation,
    readonly index: string,
    cause: unknown,
    options: {
      readonly refusedIds?: readonly string[];
      readonly detail?: string;
      /** Whether the call can succeed once the server is back. Default {@link isTransientFailure}. */
      readonly isRetryable?: boolean;
    } = {},
  ) {
    const detail = options.detail ?? (cause instanceof Error ? cause.message : String(cause));
    super(`${backend} ${operation} on vector index ${JSON.stringify(index)} failed: ${detail}`, {
      code: "vector_store_failed",
      isRetryable:
        options.refusedIds === undefined && (options.isRetryable ?? isTransientFailure(cause)),
      cause,
    });
    if (options.refusedIds !== undefined) this.refusedIds = options.refusedIds;
  }
}

/**
 * Runs `call` and turns any error it throws into a {@link VectorStoreError}. An error of the SDK
 * (`ConfigurationError` for a wrong dimension, or a `VectorStoreError` already made) passes
 * through as it is.
 *
 * @public
 */
export async function vectorStoreCall<T>(
  backend: string,
  operation: VectorStoreOperation,
  index: string,
  call: () => Promise<T>,
  /**
   * Whether an engine error is worth retrying, for a client that wraps its connection failures in
   * a class of its own. Ored with {@link isTransientFailure}.
   */
  isRetryable?: (error: unknown) => boolean,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof LoopZeroAgentError) throw error;
    throw new VectorStoreError(backend, operation, index, error, {
      isRetryable: isTransientFailure(error) || (isRetryable?.(error) ?? false),
    });
  }
}
