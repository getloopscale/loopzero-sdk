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

import { ConfigurationError } from "./errors.js";
import type { VectorFilter, VectorMetadataValue, VectorRecord } from "./types/vector-store.js";

/** How many matches `query` returns when the query names no `limit`. @public */
export const DEFAULT_VECTOR_QUERY_LIMIT = 10;

/**
 * Throws `ConfigurationError` (`vector_dimension_mismatch`) unless `vector` has `expected` finite
 * numbers. Check every record of a batch before writing any of them.
 *
 * @public
 */
export function checkVectorDimension(
  index: string,
  expected: number,
  vector: readonly number[],
): void {
  if (vector.length === expected && expected > 0 && vector.every(Number.isFinite)) return;
  throw new ConfigurationError(
    `vector index ${index} takes ${String(expected)} finite numbers, got ${String(vector.length)}`,
    { code: "vector_dimension_mismatch" },
  );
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
