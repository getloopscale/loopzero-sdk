/**
 * What the GitHub tools share: the fixed REST origin, request headers, the status-to-failure map,
 * and the validation of repository names, paths and refs taken from the model.
 *
 * Status mapping follows "Rate limits for the REST API" (docs.github.com, API version 2022-11-28,
 * read 2026-12-01): a primary limit answers 403 or 429 with `x-ratelimit-remaining: 0` and
 * `x-ratelimit-reset` in UTC epoch seconds; a secondary limit answers 403 or 429 and may send
 * `retry-after` in seconds. Any other 403 is a permission failure.
 */

import {
  ApiRequestFailure,
  type FixedOriginClientSettings,
  requirePositiveInteger,
  requireUsableToken,
} from "./fixed-origin-client.js";

export const GITHUB_API_ORIGIN = "https://api.github.com";
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MESSAGE_MAX_CHARS = 300;

const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;

/** Options every GitHub tool factory accepts. All optional. */
export interface GithubClientOptions {
  /**
   * GitHub token (classic or fine-grained PAT, or an app token). Optional: public data works
   * without it at 60 requests per hour per IP; with it the limit is 5,000 per hour and private
   * repositories the token can see become readable. Sent only to `https://api.github.com`, never
   * returned or logged.
   */
  token?: string;
  /** Fetch implementation with the global `fetch` signature (injectable for tests). */
  fetchImpl?: typeof fetch;
  /** Timeout covering every request of one call, redirects and body included, in ms. Default 15000. */
  timeoutMs?: number;
  /** Largest response body accepted from one request, in bytes. Default 2 MiB. */
  maxResponseBytes?: number;
  /** Clock used to turn reset times into `retry_after_seconds` (injectable). Default `Date.now`. */
  now?: () => number;
}

function numericHeader(headers: Headers, name: string): number | undefined {
  const raw = headers.get(name);
  if (raw === null || !/^\d+$/.test(raw.trim())) return undefined;
  return Number(raw);
}

function rateLimitDetail(headers: Headers, nowMs: number): Record<string, string | number> {
  const retryAfter = numericHeader(headers, "retry-after");
  const reset =
    headers.get("x-ratelimit-remaining") === "0"
      ? numericHeader(headers, "x-ratelimit-reset")
      : undefined;
  const detail: Record<string, string | number> = {};
  const resource = headers.get("x-ratelimit-resource");
  if (resource !== null) detail.resource = resource;
  if (reset !== undefined) {
    detail.reset_at = new Date(reset * 1000).toISOString();
    detail.retry_after_seconds = Math.max(0, Math.ceil(reset - nowMs / 1000));
  }
  if (retryAfter !== undefined) {
    detail.retry_after_seconds = retryAfter;
    detail.reset_at ??= new Date(nowMs + retryAfter * 1000).toISOString();
  }
  return detail;
}

function isRateLimited(response: Response): boolean {
  if (response.status === 429) return true;
  return (
    response.status === 403 &&
    (response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after"))
  );
}

/** GitHub's own `message` (and the first validation error), bounded. Never carries the token. */
function upstreamMessage(bodyText: string): string | undefined {
  try {
    const body = JSON.parse(bodyText) as { message?: unknown; errors?: unknown };
    const first = Array.isArray(body.errors)
      ? (body.errors[0] as { message?: unknown })
      : undefined;
    const parts = [body.message, first?.message].filter((part) => typeof part === "string");
    return parts.length === 0 ? undefined : parts.join(": ").slice(0, MESSAGE_MAX_CHARS);
  } catch {
    return undefined;
  }
}

const PLAIN_STATUS: Readonly<
  Record<number, "unauthorized" | "forbidden" | "not_found" | "gone" | "validation_failed">
> = {
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  410: "gone",
  422: "validation_failed",
};

/** Map a GitHub non-2xx response to a typed failure. */
export function classifyGithubResponse(
  response: Response,
  bodyText: string,
  nowMs: number,
): ApiRequestFailure {
  const status = response.status;
  if (isRateLimited(response)) {
    return new ApiRequestFailure("rate_limited", {
      status,
      ...rateLimitDetail(response.headers, nowMs),
    });
  }
  const message = upstreamMessage(bodyText);
  const code = PLAIN_STATUS[status] ?? "upstream_error";
  return new ApiRequestFailure(code, { status, ...(message === undefined ? {} : { message }) });
}

/** Build the client settings for a GitHub tool; throws `RangeError` on a bad option. */
export function githubClientSettings(
  factory: string,
  opts: GithubClientOptions | undefined,
): { settings: FixedOriginClientSettings; authenticated: boolean } {
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "user-agent": "loopzero-sdk-tools",
    "x-github-api-version": "2022-11-28",
  };
  if (opts?.token !== undefined) {
    headers.authorization = `Bearer ${requireUsableToken(factory, opts.token)}`;
  }
  return {
    authenticated: opts?.token !== undefined,
    settings: {
      origin: GITHUB_API_ORIGIN,
      fetchImpl: opts?.fetchImpl ?? fetch,
      headers,
      timeoutMs: requirePositiveInteger(
        factory,
        "timeoutMs",
        opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      ),
      maxResponseBytes: requirePositiveInteger(
        factory,
        "maxResponseBytes",
        opts?.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES,
      ),
      now: opts?.now ?? Date.now,
      classify: classifyGithubResponse,
    },
  };
}

/** A repository named by the model, split and validated. */
export interface GithubRepository {
  owner: string;
  repo: string;
}

/** Validate an owner and repository name against GitHub's own charset. */
export function isValidRepositoryName(owner: string, repo: string): boolean {
  return OWNER_PATTERN.test(owner) && REPO_PATTERN.test(repo) && repo !== "." && repo !== "..";
}

/** Parse `owner/repo`; anything else is `undefined`. */
export function parseRepository(value: string): GithubRepository | undefined {
  const parts = value.trim().split("/");
  if (parts.length !== 2) return undefined;
  const [owner = "", repo = ""] = parts;
  return isValidRepositoryName(owner, repo) ? { owner, repo } : undefined;
}

function hasControlCharacter(text: string): boolean {
  return /\p{Cc}/u.test(text);
}

/**
 * Validate a repository path and return it percent-encoded per segment, or `undefined` when it
 * is unusable (`..`, `.`, empty segments, control characters). `""` and `"/"` mean the root.
 */
export function encodeRepositoryPath(path: string): string | undefined {
  const trimmed = path.replace(/^\/+|\/+$/g, "");
  if (trimmed === "") return "";
  if (hasControlCharacter(trimmed) || trimmed.length > 1024) return undefined;
  const segments = trimmed.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) return undefined;
  return segments.map(encodeURIComponent).join("/");
}

/** Whether a paginated GitHub answer announces a next page (`Link: <...>; rel="next"`). */
export function hasNextPageLink(headers: Headers): boolean {
  return /<[^>]+>;\s*rel="next"/.test(headers.get("link") ?? "");
}

/** A commit SHA, full (40) or abbreviated (7 or more) hexadecimal characters. */
export function isCommitSha(value: string): boolean {
  return /^[0-9a-fA-F]{7,40}$/.test(value);
}
