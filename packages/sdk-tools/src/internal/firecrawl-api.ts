/**
 * The HTTP client shared by the Firecrawl search adapter and the Firecrawl scrape and crawl tools.
 *
 * Firecrawl's v2 API (https://docs.firecrawl.dev, OpenAPI read on 2026-12-20) takes a bearer key and
 * answers JSON. This client sends every request to the one origin of `baseUrl` and never follows a
 * redirect, so the key cannot travel to another host. Each request has its own deadline, joined with
 * the caller's signal. A non-2xx answer becomes a {@link FirecrawlApiError} whose `code` says what
 * the caller can do about it: 401 is a bad key, 402 is an account out of credits, 429 is a rate
 * limit (with `Retry-After` when Firecrawl sends it), 5xx is Firecrawl's own failure. Nothing is
 * retried here: a retry needs a backoff policy, and the caller (or the model) owns that decision.
 *
 * The key lives only in the `Authorization` header. Firecrawl's error text is quoted in messages,
 * cut to 300 characters and with any copy of the key replaced by `[redacted]`.
 */

import { ConfigurationError } from "loopzero-sdk";

import { readBodyWithinLimit } from "./bounded-body.js";

/** Firecrawl's hosted v2 API. */
export const FIRECRAWL_API_BASE_URL = "https://api.firecrawl.dev/v2";

/** Which Firecrawl operation failed. */
export type FirecrawlOperation = "search" | "scrape" | "crawl";

/** Why a Firecrawl request failed. */
export type FirecrawlErrorCode =
  | "unauthorized"
  | "payment_required"
  | "rate_limited"
  | "server_error"
  | "request_failed"
  | "invalid_response"
  | "timeout"
  | "fetch_failed";

/** The `fetch` the Firecrawl factories call; injected in tests so nothing reaches Firecrawl. */
export type FirecrawlFetch = (url: string, init?: RequestInit) => Promise<Response>;

interface FirecrawlApiErrorInit {
  readonly operation: FirecrawlOperation;
  readonly code: FirecrawlErrorCode;
  readonly status?: number;
  readonly retryAfterSeconds?: number;
  readonly upstreamMessage?: string;
  readonly detail: string;
}

/**
 * A typed failure of one Firecrawl request. `code` is stable; `status` is the HTTP status when
 * Firecrawl answered; `retryAfterSeconds` comes from a 429's `Retry-After`; `upstreamMessage` is
 * Firecrawl's own error text, cut and redacted. The message starts with
 * `firecrawl_<operation>_failed`, like the other web search adapters, and never carries the key.
 */
export class FirecrawlApiError extends Error {
  override readonly name = "FirecrawlApiError";
  readonly operation: FirecrawlOperation;
  readonly code: FirecrawlErrorCode;
  readonly status: number | undefined;
  readonly retryAfterSeconds: number | undefined;
  readonly upstreamMessage: string | undefined;

  constructor(init: FirecrawlApiErrorInit) {
    const where = init.status === undefined ? init.code : `HTTP ${init.status} ${init.code}`;
    const upstream = init.upstreamMessage ? `: ${init.upstreamMessage}` : "";
    super(`firecrawl_${init.operation}_failed: ${where} (${init.detail})${upstream}`);
    this.operation = init.operation;
    this.code = init.code;
    this.status = init.status;
    this.retryAfterSeconds = init.retryAfterSeconds;
    this.upstreamMessage = init.upstreamMessage;
  }
}

/**
 * True for a {@link FirecrawlApiError}. It checks the error's `name` and `code` rather than its
 * class, so it also recognizes an error thrown by the copy of the class bundled into another
 * entry point of this package (`loopzero-sdk-tools/web-search-adapters`, the package root).
 */
export function isFirecrawlApiError(err: unknown): err is FirecrawlApiError {
  return (
    err instanceof Error &&
    err.name === "FirecrawlApiError" &&
    typeof (err as { code?: unknown }).code === "string"
  );
}

const UPSTREAM_MESSAGE_CHARS = 300;
/** Ceiling on one Firecrawl answer. A crawl status page is at most 10 MB by Firecrawl's docs. */
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

/** The settings a Firecrawl factory resolves once, at build time. */
export interface FirecrawlClientOptions {
  /** Firecrawl API key. Defaults to `process.env.FIRECRAWL_API_KEY`. */
  apiKey?: string;
  /** Base URL of the v2 API (default `https://api.firecrawl.dev/v2`), for a self-hosted Firecrawl. */
  baseUrl?: string;
  /** Injectable fetch (default `globalThis.fetch`), for offline tests. */
  fetchImpl?: FirecrawlFetch;
}

/** A client bound to one key and one base URL. */
export interface FirecrawlClient {
  /** The base URL without a trailing slash. */
  readonly baseUrl: string;
  /** The origin of `baseUrl`; the only origin the key is sent to. */
  readonly origin: string;
  /** Send one JSON request and return the parsed JSON object, or throw {@link FirecrawlApiError}. */
  request(call: FirecrawlCall): Promise<Record<string, unknown>>;
}

/** One request of {@link FirecrawlClient.request}. */
export interface FirecrawlCall {
  readonly operation: FirecrawlOperation;
  readonly method: "GET" | "POST" | "DELETE";
  /** An absolute URL on the client's origin. */
  readonly url: string;
  readonly body?: unknown;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

function resolveBaseUrl(factory: string, raw: string): URL {
  const fail = (): never => {
    throw new ConfigurationError(`${factory}: baseUrl must be an absolute http or https URL.`, {
      code: "invalid_base_url",
    });
  };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return fail();
  }
  return url.protocol === "http:" || url.protocol === "https:" ? url : fail();
}

/** Read the key (option, then `FIRECRAWL_API_KEY`) and validate the base URL; throws at build time. */
export function createFirecrawlClient(
  factory: string,
  opts: FirecrawlClientOptions,
): FirecrawlClient {
  const apiKey = (opts.apiKey ?? process.env.FIRECRAWL_API_KEY)?.trim();
  if (!apiKey) {
    throw new ConfigurationError(
      "FIRECRAWL_API_KEY is not set (pass { apiKey } or set the env var).",
      { code: "no_api_key" },
    );
  }
  const base = resolveBaseUrl(factory, opts.baseUrl ?? FIRECRAWL_API_BASE_URL);
  const baseUrl = base.toString().replace(/\/+$/, "");
  const fetchImpl: FirecrawlFetch = opts.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
  const redact = (text: string) => text.split(apiKey).join("[redacted]");

  return {
    baseUrl,
    origin: base.origin,
    async request(call) {
      const signal = call.signal
        ? AbortSignal.any([AbortSignal.timeout(call.timeoutMs), call.signal])
        : AbortSignal.timeout(call.timeoutMs);
      let response: Response;
      try {
        response = await fetchImpl(call.url, {
          method: call.method,
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          ...(call.body === undefined ? {} : { body: JSON.stringify(call.body) }),
          redirect: "manual",
          signal,
        });
      } catch (err) {
        throw transportFailure(call, err, redact);
      }
      const text = await readText(call.operation, response);
      if (!response.ok) throw statusFailure(call.operation, response, text, redact);
      return parseObject(call.operation, response.status, text, redact);
    },
  };
}

function transportFailure(
  call: FirecrawlCall,
  err: unknown,
  redact: (text: string) => string,
): FirecrawlApiError {
  const name = (err as { name?: unknown } | null)?.name;
  if (name === "TimeoutError" || (name === "AbortError" && !call.signal?.aborted)) {
    return new FirecrawlApiError({
      operation: call.operation,
      code: "timeout",
      detail: `no answer from Firecrawl within ${call.timeoutMs} ms`,
    });
  }
  const message = err instanceof Error ? err.message : String(err);
  return new FirecrawlApiError({
    operation: call.operation,
    code: "fetch_failed",
    detail: call.signal?.aborted ? "the request was aborted" : "could not reach Firecrawl",
    upstreamMessage: cut(redact(message)),
  });
}

async function readText(operation: FirecrawlOperation, response: Response): Promise<string> {
  const bytes = await readBodyWithinLimit(
    response,
    MAX_RESPONSE_BYTES,
    () =>
      new FirecrawlApiError({
        operation,
        code: "invalid_response",
        status: response.status,
        detail: `the answer is larger than ${MAX_RESPONSE_BYTES} bytes`,
      }),
  );
  return new TextDecoder("utf-8").decode(bytes);
}

const STATUS_CODES: Readonly<Record<number, readonly [FirecrawlErrorCode, string]>> = {
  401: ["unauthorized", "Firecrawl refused the API key; check FIRECRAWL_API_KEY"],
  402: ["payment_required", "the Firecrawl account is out of credits"],
};

function statusFailure(
  operation: FirecrawlOperation,
  response: Response,
  text: string,
  redact: (text: string) => string,
): FirecrawlApiError {
  const status = response.status;
  const upstreamMessage = upstreamError(text, redact);
  const known = STATUS_CODES[status];
  if (known) {
    return new FirecrawlApiError({
      operation,
      code: known[0],
      status,
      detail: known[1],
      upstreamMessage,
    });
  }
  if (status === 429) {
    const retryAfterSeconds = retryAfter(response.headers.get("retry-after"));
    return new FirecrawlApiError({
      operation,
      code: "rate_limited",
      status,
      retryAfterSeconds,
      detail:
        retryAfterSeconds === undefined
          ? "rate limited by Firecrawl; wait before retrying"
          : `rate limited by Firecrawl; retry after ${retryAfterSeconds} s`,
      upstreamMessage,
    });
  }
  if (status >= 500) {
    return new FirecrawlApiError({
      operation,
      code: "server_error",
      status,
      detail: "Firecrawl server error",
      upstreamMessage,
    });
  }
  return new FirecrawlApiError({
    operation,
    code: "request_failed",
    status,
    detail:
      status >= 300 && status < 400 ? "unexpected redirect" : "Firecrawl rejected the request",
    upstreamMessage,
  });
}

/** `Retry-After` in seconds: a number of seconds or an HTTP date. */
function retryAfter(header: string | null): number | undefined {
  if (header === null || header.trim() === "") return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const date = Date.parse(header);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, Math.ceil((date - Date.now()) / 1000));
}

function cut(text: string): string {
  return text.length <= UPSTREAM_MESSAGE_CHARS
    ? text
    : `${text.slice(0, UPSTREAM_MESSAGE_CHARS)}...`;
}

function upstreamError(text: string, redact: (text: string) => string): string | undefined {
  let message: unknown;
  try {
    const parsed = JSON.parse(text) as { error?: unknown } | null;
    message = parsed?.error;
  } catch {
    message = text;
  }
  if (typeof message !== "string" || message.trim() === "") return undefined;
  return cut(redact(message.trim()));
}

function parseObject(
  operation: FirecrawlOperation,
  status: number,
  text: string,
  redact: (text: string) => string,
): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new FirecrawlApiError({
      operation,
      code: "invalid_response",
      status,
      detail: "the answer is not JSON",
    });
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new FirecrawlApiError({
      operation,
      code: "invalid_response",
      status,
      detail: "the answer is not a JSON object",
    });
  }
  const body = parsed as Record<string, unknown>;
  if (body.success === false) {
    throw new FirecrawlApiError({
      operation,
      code: "request_failed",
      status,
      detail: "Firecrawl reported success: false",
      upstreamMessage: upstreamError(text, redact),
    });
  }
  return body;
}

/** The JSON a tool returns for a failed Firecrawl request. */
export function firecrawlFailureResult(err: FirecrawlApiError): Record<string, unknown> {
  return {
    ok: false,
    error: err.code,
    ...(err.status === undefined ? {} : { status: err.status }),
    ...(err.retryAfterSeconds === undefined ? {} : { retry_after_seconds: err.retryAfterSeconds }),
    message: err.message,
  };
}
