/**
 * Narrow fields of an untyped JSON answer without trusting its shape: each reader returns the
 * value when it has the expected type and a neutral value otherwise, and the `require*` readers
 * turn a wrong shape into a typed `invalid_response`.
 */

import { ApiRequestFailure } from "./fixed-origin-client.js";

export type JsonRecord = Record<string, unknown>;

export function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The string, or `null`. */
export function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** The finite number, or `null`. */
export function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** The finite number, or `0` (for counters GitHub and the Hub always send). */
export function count(value: unknown): number {
  return num(value) ?? 0;
}

/** Up to `max` string items of a list; non-strings are dropped. */
export function strings(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string").slice(0, max);
}

/** Names of a list whose items are strings or `{ name }` objects (GitHub labels, for one). */
export function names(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === "string" ? item : isRecord(item) ? str(item.name) : null))
    .filter((name): name is string => name !== null);
}

export function requireRecord(value: unknown, what: string): JsonRecord {
  if (!isRecord(value)) {
    throw new ApiRequestFailure("invalid_response", { reason: `${what} is not an object` });
  }
  return value;
}

export function requireArray(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new ApiRequestFailure("invalid_response", { reason: `${what} is not a list` });
  }
  return value;
}
