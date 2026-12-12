/**
 * Checks every System One front applies to its options before any request: the timeout, the
 * boolean threshold, the base URL, the batch concurrency and inline media, plus the API key lookup.
 *
 * Internal module, not part of the public API.
 */

import { AuthenticationError } from "../../errors.js";

export const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 600_000;
export const DEFAULT_BOOLEAN_THRESHOLD = 0.5;
export const DEFAULT_CONCURRENCY = 4;
const MAX_CONCURRENCY = 32;

/** What is wrong with the options every front shares, or `undefined`. */
export function sharedOptionsProblem(options: {
  baseUrl?: unknown;
  timeoutMs?: unknown;
  booleanThreshold?: unknown;
}): string | undefined {
  const { baseUrl, timeoutMs, booleanThreshold } = options;
  if (baseUrl !== undefined && (typeof baseUrl !== "string" || !URL.canParse(baseUrl))) {
    return `baseUrl must be an absolute URL, got ${JSON.stringify(baseUrl)}`;
  }
  if (
    timeoutMs !== undefined &&
    !(
      Number.isInteger(timeoutMs) &&
      (timeoutMs as number) >= 1 &&
      (timeoutMs as number) <= MAX_TIMEOUT_MS
    )
  ) {
    return `timeoutMs must be an integer from 1 to ${MAX_TIMEOUT_MS}, got ${String(timeoutMs)}`;
  }
  if (
    booleanThreshold !== undefined &&
    !(typeof booleanThreshold === "number" && booleanThreshold > 0 && booleanThreshold < 1)
  ) {
    return `booleanThreshold must be a number strictly between 0 and 1, got ${String(booleanThreshold)}`;
  }
  return undefined;
}

/** What is wrong with a batch's `concurrency`, or `undefined`. */
export function concurrencyProblem(concurrency: unknown): string | undefined {
  if (
    Number.isInteger(concurrency) &&
    (concurrency as number) >= 1 &&
    (concurrency as number) <= MAX_CONCURRENCY
  ) {
    return undefined;
  }
  return `concurrency must be an integer from 1 to ${MAX_CONCURRENCY}, got ${String(concurrency)}`;
}

/** The rules a list of inline media must meet. */
export interface MediaSpec {
  /** The option's name in messages, e.g. `"images"`. */
  field: string;
  limit: number;
  /** A whole base64 `data:` URL of an accepted type. */
  pattern: RegExp;
  /** The accepted types, in words. */
  kinds: string;
}

/** What is wrong with a list of base64 `data:` URLs, or `undefined`. */
export function mediaProblem(values: unknown, spec: MediaSpec): string | undefined {
  if (values === undefined) return undefined;
  const { field, limit, pattern, kinds } = spec;
  if (!Array.isArray(values) || values.length === 0 || values.length > limit) {
    return `${field} must hold 1 to ${limit} entries when given`;
  }
  const bad = values.findIndex((value) => typeof value !== "string" || !pattern.test(value));
  return bad === -1 ? undefined : `${field}[${bad}] is not a base64 data URL of ${kinds}`;
}

/** The key the caller passed, else the first set variable; throws when there is none. */
export function resolveDecisionApiKey(lookup: {
  apiKey: string | undefined;
  variables: readonly string[];
  /** Names the backend in the error, e.g. `"liquid decision"`. */
  label: string;
  code: string;
}): string {
  const { apiKey, variables, label, code } = lookup;
  const key =
    apiKey ?? variables.map((name) => process.env[name]).find((value) => value !== undefined);
  if (key === undefined || key.trim().length === 0) {
    const names = variables.join(" or ");
    throw new AuthenticationError(`${label} needs an API key: pass apiKey, or set ${names}`, {
      code,
    });
  }
  return key;
}

/** The timing, cancellation, transport and threshold a call takes from the caller's options. */
export function callSettings(options: {
  timeoutMs?: number | undefined;
  signal?: AbortSignal | undefined;
  fetch?: typeof globalThis.fetch | undefined;
  booleanThreshold?: number | undefined;
}): {
  timeoutMs: number;
  signal?: AbortSignal;
  fetch?: typeof globalThis.fetch;
  booleanThreshold: number;
} {
  const { signal, fetch } = options;
  return {
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    ...(signal !== undefined ? { signal } : {}),
    ...(fetch !== undefined ? { fetch } : {}),
    booleanThreshold: options.booleanThreshold ?? DEFAULT_BOOLEAN_THRESHOLD,
  };
}
