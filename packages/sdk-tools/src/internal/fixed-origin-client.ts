/**
 * A GET-only JSON/text client bound to ONE origin, shared by the GitHub and Hugging Face Hub tools.
 *
 * Every request URL is built by the tool from validated parts and the origin is a constant, so the
 * model can never choose the host. Redirects are followed by hand and only while they stay on the
 * same origin: GitHub answers a renamed repository with a 301 to `api.github.com/repositories/<id>`
 * and the Hub answers a renamed one with a relative 307, and both are worth following, but a hop
 * to any other origin is refused before the token could travel with it. The whole exchange (every
 * hop plus the body read) shares one timeout, and the body is read as a stream and cut off at
 * `maxResponseBytes` so an oversized answer is refused without being buffered.
 *
 * The token lives only in the request headers. Nothing in a {@link ApiRequestFailure} carries a
 * header, and the upstream messages a failure may quote come from the response body, which never
 * contains the request's credentials.
 */

import { readBodyWithinLimit } from "./bounded-body.js";

/** Stable failure codes shared by the GitHub and Hub tools. */
export type ApiFailureCode =
  | "not_found"
  | "gone"
  | "unauthorized"
  | "forbidden"
  | "rate_limited"
  | "validation_failed"
  | "redirect_blocked"
  | "upstream_error"
  | "timeout"
  | "aborted"
  | "fetch_failed"
  | "invalid_response"
  | "too_large"
  | "job_in_progress"
  | "log_unavailable";

/** Extra, JSON-safe fields a failure carries next to its code. */
export type ApiFailureDetail = Record<string, string | number | boolean | null>;

/** A typed upstream failure. Tools turn it into `{ ok: false, error: code, ...detail }`. */
export class ApiRequestFailure extends Error {
  override readonly name = "ApiRequestFailure";
  constructor(
    readonly code: ApiFailureCode,
    readonly detail: ApiFailureDetail = {},
  ) {
    super(`${code}${Object.keys(detail).length > 0 ? ` ${JSON.stringify(detail)}` : ""}`);
  }
}

/** Maps a non-2xx, non-redirect response to a failure. `bodyText` is already size-capped. */
export type StatusClassifier = (
  response: Response,
  bodyText: string,
  nowMs: number,
) => ApiRequestFailure;

/** Everything one origin's client needs; built once per tool factory. */
export interface FixedOriginClientSettings {
  /** `https://host` with no path, e.g. `https://api.github.com`. */
  origin: string;
  fetchImpl: typeof fetch;
  headers: Readonly<Record<string, string>>;
  timeoutMs: number;
  maxResponseBytes: number;
  now: () => number;
  classify: StatusClassifier;
}

/** The successful outcome of one request: the final body text and response headers. */
export interface FixedOriginResponse {
  text: string;
  headers: Headers;
  status: number;
}

const MAX_REDIRECTS = 3;
const ERROR_BODY_BYTES = 16_384;

function isRedirect(status: number): boolean {
  return status >= 300 && status < 400 && status !== 304;
}

function nextHop(response: Response, current: URL, origin: string): URL {
  const location = response.headers.get("location");
  if (location === null) {
    throw new ApiRequestFailure("redirect_blocked", { status: response.status });
  }
  const target = new URL(location, current);
  if (target.origin !== origin) {
    throw new ApiRequestFailure("redirect_blocked", {
      status: response.status,
      reason: "redirect leaves the fixed origin",
    });
  }
  return target;
}

/** Read at most `limit` bytes of the body; more than that throws `too_large`. */
export async function readCappedText(response: Response, limit: number): Promise<string> {
  const bytes = await readBodyWithinLimit(response, limit, (excess) =>
    "declaredBytes" in excess
      ? new ApiRequestFailure("too_large", { size: excess.declaredBytes, limit })
      : new ApiRequestFailure("too_large", { size_at_least: excess.receivedAtLeast, limit }),
  );
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8");
}

async function readErrorBody(response: Response): Promise<string> {
  try {
    return await readCappedText(response, ERROR_BODY_BYTES);
  } catch (err) {
    if (err instanceof ApiRequestFailure) return "";
    throw err;
  }
}

function linkedSignal(timeoutMs: number, runSignal: AbortSignal | undefined) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return {
    timeout,
    signal: runSignal === undefined ? timeout : AbortSignal.any([timeout, runSignal]),
  };
}

/**
 * Map a failed exchange to an {@link ApiRequestFailure}: a failure already typed passes through,
 * then the shared timeout, the caller's abort, and otherwise `unreachable` with the error's name
 * (never its message, which may quote the URL). The default `unreachable` is `fetch_failed`.
 */
export function transportFailure(
  err: unknown,
  timeout: AbortSignal,
  timeoutMs: number,
  unreachable: (errorName: string) => ApiRequestFailure = (errorName) =>
    new ApiRequestFailure("fetch_failed", { error_name: errorName }),
): ApiRequestFailure {
  if (err instanceof ApiRequestFailure) return err;
  if (timeout.aborted) return new ApiRequestFailure("timeout", { timeout_ms: timeoutMs });
  const name = (err as { name?: unknown } | null)?.name;
  if (name === "AbortError") return new ApiRequestFailure("aborted");
  return unreachable(typeof name === "string" ? name : "unknown");
}

async function exchange(
  settings: FixedOriginClientSettings,
  start: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<FixedOriginResponse> {
  let url = start;
  for (let hop = 0; ; hop++) {
    const response = await settings.fetchImpl(url.href, {
      method: "GET",
      redirect: "manual",
      signal,
      headers,
    });
    if (isRedirect(response.status)) {
      if (hop >= MAX_REDIRECTS) {
        throw new ApiRequestFailure("redirect_blocked", { reason: "too many redirects" });
      }
      url = nextHop(response, url, settings.origin);
      await response.body?.cancel();
      continue;
    }
    if (response.status < 200 || response.status >= 300) {
      throw settings.classify(response, await readErrorBody(response), settings.now());
    }
    const text = await readCappedText(response, settings.maxResponseBytes);
    return { text, headers: response.headers, status: response.status };
  }
}

/**
 * GET `pathAndQuery` (which must start with `/`) on the fixed origin. Throws only
 * {@link ApiRequestFailure}; a run-level abort surfaces as code `aborted`.
 */
export async function getText(
  settings: FixedOriginClientSettings,
  pathAndQuery: string,
  options: { accept?: string; signal?: AbortSignal | undefined } = {},
): Promise<FixedOriginResponse> {
  const start = new URL(pathAndQuery, settings.origin);
  if (start.origin !== settings.origin) {
    throw new Error(`fixed-origin-client: "${pathAndQuery}" escapes ${settings.origin}`);
  }
  const headers = { ...settings.headers, ...(options.accept ? { accept: options.accept } : {}) };
  const { timeout, signal } = linkedSignal(settings.timeoutMs, options.signal);
  try {
    return await exchange(settings, start, headers, signal);
  } catch (err) {
    throw transportFailure(err, timeout, settings.timeoutMs);
  }
}

/**
 * GET `pathAndQuery` on the fixed origin WITHOUT following a redirect, and return the absolute
 * `Location` it points to. For endpoints that answer with a redirect to signed storage on another
 * host (GitHub's job-log download): the caller decides whether that host is acceptable and fetches
 * it without the origin's credentials. A 2xx answer or a redirect with no `Location` is
 * `invalid_response`; any other status goes through the origin's classifier.
 */
export async function getRedirectLocation(
  settings: FixedOriginClientSettings,
  pathAndQuery: string,
  options: { signal?: AbortSignal | undefined } = {},
): Promise<URL> {
  const start = new URL(pathAndQuery, settings.origin);
  if (start.origin !== settings.origin) {
    throw new Error(`fixed-origin-client: "${pathAndQuery}" escapes ${settings.origin}`);
  }
  const { timeout, signal } = linkedSignal(settings.timeoutMs, options.signal);
  try {
    const response = await settings.fetchImpl(start.href, {
      method: "GET",
      redirect: "manual",
      signal,
      headers: { ...settings.headers },
    });
    if (isRedirect(response.status)) {
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (location === null || !URL.canParse(location, start.href)) {
        throw new ApiRequestFailure("invalid_response", {
          reason: "redirect without a usable location",
        });
      }
      return new URL(location, start);
    }
    if (response.status >= 200 && response.status < 300) {
      await response.body?.cancel();
      throw new ApiRequestFailure("invalid_response", {
        reason: `expected a redirect, got status ${response.status}`,
      });
    }
    throw settings.classify(response, await readErrorBody(response), settings.now());
  } catch (err) {
    throw transportFailure(err, timeout, settings.timeoutMs);
  }
}

/** {@link getText} followed by `JSON.parse`; a body that is not JSON is `invalid_response`. */
export async function getJson(
  settings: FixedOriginClientSettings,
  pathAndQuery: string,
  options: { accept?: string; signal?: AbortSignal | undefined } = {},
): Promise<{ value: unknown; headers: Headers }> {
  const { text, headers } = await getText(settings, pathAndQuery, options);
  try {
    return { value: JSON.parse(text) as unknown, headers };
  } catch {
    throw new ApiRequestFailure("invalid_response", { reason: "body is not JSON" });
  }
}

/** Throw `RangeError` naming the factory and option unless `value` is a positive integer. */
export function requirePositiveInteger(factory: string, name: string, value: number): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${factory}: ${name} must be a positive integer, got ${value}`);
  }
  return value;
}

/** Throw `RangeError` unless the token is non-blank and has no control character. */
export function requireUsableToken(factory: string, token: string): string {
  const hasControl = Array.from(token).some((char) => {
    const code = char.charCodeAt(0);
    return code < 0x20 || code === 0x7f;
  });
  if (token.trim() === "" || hasControl) {
    throw new RangeError(`${factory}: token must be non-blank and free of control characters`);
  }
  return token;
}

/** Cut `text` to at most `max` code points; reports whether anything was cut. */
export function cutText(text: unknown, max: number): { text: string; truncated: boolean } {
  if (typeof text !== "string") return { text: "", truncated: false };
  if (text.length <= max) return { text, truncated: false };
  const points = Array.from(text);
  if (points.length <= max) return { text, truncated: false };
  return { text: points.slice(0, max).join(""), truncated: true };
}

/** Text form of a typed failure, as every GitHub and Hub tool returns it. */
export function failureResult(err: unknown, context: ApiFailureDetail): string {
  if (!(err instanceof ApiRequestFailure)) throw err;
  return JSON.stringify({ ok: false, error: err.code, ...context, ...err.detail });
}
