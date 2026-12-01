/**
 * What the Hugging Face Hub tools share: the fixed origin, request headers, the status-to-failure
 * map, and the validation of repository ids and revisions taken from the model.
 *
 * Rate limits follow "Hub Rate limits" (huggingface.co/docs/hub/rate-limits, read 2026-12-01): an
 * exceeded limit answers 429, and every answer carries `RateLimit: "<bucket>";r=<remaining>;t=<seconds
 * until reset>` (IETF draft-ietf-httpapi-ratelimit-headers). Anonymous callers get 500 API requests
 * per 5-minute window per IP.
 *
 * Observed on 2026-12-01 without a token: `GET /api/models/<missing>/<repo>` answers 401
 * `{"error":"Invalid username or password."}`, the same answer a private repository gets, so a 401
 * here never proves the repository exists.
 */

import {
  type ApiFailureCode,
  ApiRequestFailure,
  type FixedOriginClientSettings,
  requirePositiveInteger,
  requireUsableToken,
} from "./fixed-origin-client.js";

export const HUGGINGFACE_ORIGIN = "https://huggingface.co";
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MESSAGE_MAX_CHARS = 300;
const REPO_PART = "[A-Za-z0-9](?:[A-Za-z0-9._-]{0,95})";
const REPO_ID_PATTERN = new RegExp(`^${REPO_PART}(?:/${REPO_PART})?$`);

/** The three kinds of Hub repository. */
export type HubRepoKind = "model" | "dataset" | "space";

/** Options every Hub tool factory accepts. All optional. */
export interface HuggingfaceClientOptions {
  /**
   * Hugging Face user access token. Optional: public repositories and papers work without it;
   * with it the rate limit rises and private or gated repositories the token can read become
   * readable. Sent only to `https://huggingface.co`, never returned or logged.
   */
  token?: string;
  /** Fetch implementation with the global `fetch` signature (injectable for tests). */
  fetchImpl?: typeof fetch;
  /** Timeout covering every request of one call, redirects and body included, in ms. Default 15000. */
  timeoutMs?: number;
  /** Largest response body accepted from one request, in bytes. Default 2 MiB. */
  maxResponseBytes?: number;
  /** Clock used to compute `reset_at` (injectable). Default `Date.now`. */
  now?: () => number;
}

function resetSeconds(headers: Headers): number | undefined {
  const retryAfter = headers.get("retry-after");
  if (retryAfter !== null && /^\d+$/.test(retryAfter.trim())) return Number(retryAfter);
  const match = /(?:^|;)\s*t=(\d+)/.exec(headers.get("ratelimit") ?? "");
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

function upstreamMessage(response: Response, bodyText: string): string | undefined {
  const header = response.headers.get("x-error-message");
  if (header !== null) return header.slice(0, MESSAGE_MAX_CHARS);
  try {
    const body = JSON.parse(bodyText) as { error?: unknown };
    return typeof body.error === "string" ? body.error.slice(0, MESSAGE_MAX_CHARS) : undefined;
  } catch {
    return undefined;
  }
}

const PLAIN_STATUS: Readonly<Record<number, ApiFailureCode>> = {
  400: "validation_failed",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  410: "gone",
  422: "validation_failed",
};

function rateLimited(response: Response, nowMs: number): ApiRequestFailure {
  const seconds = resetSeconds(response.headers);
  return new ApiRequestFailure("rate_limited", {
    status: 429,
    ...(seconds === undefined
      ? {}
      : { retry_after_seconds: seconds, reset_at: new Date(nowMs + seconds * 1000).toISOString() }),
  });
}

/** Map a Hub non-2xx response to a typed failure. */
export function classifyHuggingfaceResponse(
  response: Response,
  bodyText: string,
  nowMs: number,
): ApiRequestFailure {
  if (response.status === 429) return rateLimited(response, nowMs);
  const message = upstreamMessage(response, bodyText);
  const errorCode = response.headers.get("x-error-code");
  return new ApiRequestFailure(PLAIN_STATUS[response.status] ?? "upstream_error", {
    status: response.status,
    ...(message === undefined ? {} : { message }),
    ...(errorCode === null ? {} : { hub_error_code: errorCode.slice(0, 64) }),
    ...(response.status === 401
      ? {
          hint: "the Hub answers 401 for a repository that does not exist as well as for one that needs a token",
        }
      : {}),
  });
}

/** Build the client settings for a Hub tool; throws `RangeError` on a bad option. */
export function huggingfaceClientSettings(
  factory: string,
  opts: HuggingfaceClientOptions | undefined,
): FixedOriginClientSettings {
  const headers: Record<string, string> = {
    accept: "application/json",
    "user-agent": "loopzero-sdk-tools",
  };
  if (opts?.token !== undefined) {
    headers.authorization = `Bearer ${requireUsableToken(factory, opts.token)}`;
  }
  return {
    origin: HUGGINGFACE_ORIGIN,
    fetchImpl: opts?.fetchImpl ?? fetch,
    headers,
    timeoutMs: requirePositiveInteger(factory, "timeoutMs", opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    maxResponseBytes: requirePositiveInteger(
      factory,
      "maxResponseBytes",
      opts?.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES,
    ),
    now: opts?.now ?? Date.now,
    classify: classifyHuggingfaceResponse,
  };
}

/** `name` or `namespace/name` with the Hub's repository charset. */
export function isValidHubRepoId(id: string): boolean {
  return REPO_ID_PATTERN.test(id) && !id.split("/").some((part) => part === "." || part === "..");
}

/** `/api/models`, `/api/datasets` or `/api/spaces`. */
export function apiCollection(kind: HubRepoKind): string {
  return `/api/${kind}s`;
}

/** The web path prefix of a repository: `""` for models, `datasets/` or `spaces/` otherwise. */
export function webPrefix(kind: HubRepoKind): string {
  return kind === "model" ? "" : `${kind}s/`;
}
