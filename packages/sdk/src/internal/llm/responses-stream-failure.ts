/**
 * How the Responses API transport reads a failure the provider reports INSIDE a stream that began
 * with HTTP 200, and turns it into the same typed error a non-2xx response would produce.
 *
 * An `error` event carries its fields under `event.error`, with a `headers` object holding
 * `retry-after`; `response.failed` carries them under `event.response.error`. Both shapes were
 * recorded from the Codex backend on 2026-12-04 (getloopscale/loopzero#27). The run stops at
 * whichever arrives first, so both are read.
 *
 * Internal module, not part of the public API.
 */
import { mapOpenAICompatibleError } from "../error-mappers/openai-compatible.js";

/** What a provider says about a failure, on an `error` event or on `response.failed`. */
export interface ResponsesErrorFields {
  message?: string;
  code?: string | null;
  type?: string | null;
}

/** The fields of an `error` event, which also carries the headers the backend would have sent. */
export interface ResponsesEventError extends ResponsesErrorFields {
  headers?: Record<string, string>;
}

/** The part of a stream event this module reads. */
interface FailureEvent {
  type?: string;
  response?: { error?: ResponsesErrorFields };
  error?: ResponsesEventError;
  message?: string;
}

/**
 * A terminal failure read from the stream: the provider's words, its own code, the HTTP status the
 * failure stands for, and the headers the event carried.
 */
interface ResponsesStreamFailure {
  message: string;
  providerCode?: string;
  providerType?: string;
  status: number;
  headers?: Record<string, string>;
}

const nonEmpty = (value: string | null | undefined): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;

/**
 * The HTTP status an in-stream failure stands for. The stream itself answered 200, so the status
 * has to come from the provider's code: an overload is a 503 (retryable, and the backend sends a
 * `retry-after` with it), a rate limit is a 429, and anything else stays a 502, the upstream
 * failure it was mapped to before the code was read.
 */
function statusOfStreamFailure(code: string | undefined, type: string | undefined): number {
  const words = `${code ?? ""} ${type ?? ""}`.toLowerCase();
  if (words.includes("overloaded") || words.includes("service_unavailable")) return 503;
  if (words.includes("rate_limit")) return 429;
  return 502;
}

/** The failure a terminal event reports, or `undefined` when the event is not one. */
export function readStreamFailure(event: FailureEvent): ResponsesStreamFailure | undefined {
  if (event.type !== "response.failed" && event.type !== "error") return undefined;
  const fields = event.error ?? event.response?.error;
  const providerCode = nonEmpty(fields?.code);
  const providerType = nonEmpty(fields?.type);
  const message = nonEmpty(fields?.message) ?? nonEmpty(event.message) ?? "responses stream failed";
  return {
    message: providerCode === undefined ? message : `${message} (${providerCode})`,
    ...(providerCode !== undefined ? { providerCode } : {}),
    ...(providerType !== undefined ? { providerType } : {}),
    status: statusOfStreamFailure(providerCode, providerType),
    ...(event.error?.headers !== undefined ? { headers: event.error.headers } : {}),
  };
}

/** The typed error for a failure read from the stream, classified by the status it stands for. */
export function streamFailureError(
  providerId: string,
  failure: ResponsesStreamFailure,
  responseHeaders: Headers,
): Error {
  return mapOpenAICompatibleError({
    providerId,
    status: failure.status,
    body: {
      error: {
        message: failure.message,
        ...(failure.providerCode !== undefined ? { code: failure.providerCode } : {}),
        ...(failure.providerType !== undefined ? { type: failure.providerType } : {}),
      },
    },
    headers: streamFailureHeaders(responseHeaders, failure.headers),
    endpoint: "/responses",
  });
}

/**
 * The response headers with the ones an `error` event carried laid over them. The event's values
 * win: they describe this failure, while the response headers were sent before the stream began.
 */
function streamFailureHeaders(
  responseHeaders: Headers,
  eventHeaders: Record<string, string> | undefined,
): Headers {
  if (eventHeaders === undefined) return responseHeaders;
  const merged = new Headers(responseHeaders);
  for (const [name, value] of Object.entries(eventHeaders)) {
    if (typeof value === "string") merged.set(name, value);
  }
  return merged;
}
