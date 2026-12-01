/**
 * The HTTP plumbing shared by the speech and transcription backends of `loopzero-sdk-tools/voice`.
 *
 * One POST per call, to a URL built from the consumer's `baseUrl` and a fixed path. The key lives
 * only in the `authorization` header. Redirects are never followed (a redirect would carry the key
 * to wherever it points), the whole exchange shares one deadline, and every body is read as a
 * stream and cut off at a ceiling, so an oversized answer is refused without being buffered.
 *
 * Nothing in a {@link VoiceProviderFailure} carries a request header or the request URL's query:
 * the upstream text a failure may quote comes from the response body, which never holds the key.
 */

/** Stable failure codes of the voice backends. */
export type VoiceFailureCode =
  | "unauthorized"
  | "forbidden"
  | "rate_limited"
  | "invalid_request"
  | "payment_required"
  | "not_found"
  | "upstream_error"
  | "redirect_blocked"
  | "timeout"
  | "aborted"
  | "fetch_failed"
  | "too_large"
  | "invalid_response"
  | "unsupported_audio_type"
  | "empty_audio"
  | "empty_transcript";

/** Extra, JSON-safe fields a failure carries next to its code. */
export type VoiceFailureDetail = Record<string, string | number | boolean | null>;

/**
 * A typed failure of one speech or transcription call. `operation` says which side failed, `code`
 * why, and `detail` holds the HTTP status, the provider's own message (cut to 300 characters) and
 * any limit that was crossed.
 */
export class VoiceProviderFailure extends Error {
  override readonly name = "VoiceProviderFailure";
  constructor(
    readonly operation: "speech" | "transcription",
    readonly code: VoiceFailureCode,
    readonly detail: VoiceFailureDetail = {},
  ) {
    super(
      `${operation} failed: ${code}${Object.keys(detail).length > 0 ? ` ${JSON.stringify(detail)}` : ""}`,
    );
  }
}

/** How much of an error body is read, and how much of the provider's message a failure keeps. */
const ERROR_BODY_BYTES = 16 * 1024;
const ERROR_TEXT_CHARS = 300;

const STATUS_CODES: Readonly<Record<number, VoiceFailureCode>> = {
  400: "invalid_request",
  401: "unauthorized",
  402: "payment_required",
  403: "forbidden",
  404: "not_found",
  413: "too_large",
  415: "unsupported_audio_type",
  422: "invalid_request",
  429: "rate_limited",
};

/** The `fetch` the backends call; injected in tests so nothing reaches a provider. */
export type VoiceFetch = (url: string, init: RequestInit) => Promise<Response>;

/** What every backend's options share: who to call, with what key, under which deadline. */
export interface VoiceEndpointOptions {
  /** API key sent as `Authorization: Bearer <key>`. Required, never read from the environment. */
  apiKey: string;
  /**
   * Root of the OpenAI-compatible API, such as `https://api.openai.com/v1` or
   * {@link OPENROUTER_BASE_URL}. Required: the backend never picks a provider on its own.
   */
  baseUrl: string;
  /** Deadline of one call, headers and body together. Omitted ⇒ 60 000 ms. */
  timeoutMs?: number;
  /** Injectable `fetch` (default `globalThis.fetch`), for offline tests. */
  fetchImpl?: VoiceFetch;
}

/** OpenRouter's API root, which serves `/audio/speech`, `/audio/transcriptions` and chat completions. */
export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

export const DEFAULT_VOICE_TIMEOUT_MS = 60_000;

/** Settings every backend resolves once, at build time. */
export interface ResolvedEndpoint {
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly timeoutMs: number;
  readonly fetchImpl: VoiceFetch;
}

/** Validate the options a factory received; a bad value throws at build time, not on first use. */
export function resolveEndpoint(factory: string, opts: VoiceEndpointOptions): ResolvedEndpoint {
  if (typeof opts.apiKey !== "string" || opts.apiKey.trim() === "") {
    throw new TypeError(`${factory}: apiKey must be a non-empty string`);
  }
  let url: URL;
  try {
    url = new URL(opts.baseUrl);
  } catch {
    throw new TypeError(`${factory}: baseUrl must be an absolute URL, got ${String(opts.baseUrl)}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new TypeError(`${factory}: baseUrl must be http or https, got ${url.protocol}`);
  }
  const timeoutMs = opts.timeoutMs ?? DEFAULT_VOICE_TIMEOUT_MS;
  requirePositive(factory, "timeoutMs", timeoutMs);
  return {
    apiKey: opts.apiKey.trim(),
    baseUrl: opts.baseUrl.replace(/\/+$/, ""),
    timeoutMs,
    fetchImpl: opts.fetchImpl ?? ((url, init) => globalThis.fetch(url, init)),
  };
}

export function requirePositive(factory: string, name: string, value: number): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${factory}: ${name} must be a positive integer, got ${value}`);
  }
  return value;
}

export function requireNonEmpty(factory: string, name: string, value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`${factory}: ${name} must be a non-empty string`);
  }
  return value;
}

/** A request body and its content type; `FormData` sets its own boundary header. */
export type VoiceRequestBody = { json: unknown } | { form: FormData };

/**
 * POST `body` to `<baseUrl><path>` and return the 2xx response, its body still unread. A non-2xx
 * answer, a redirect, a timeout or a transport error becomes a {@link VoiceProviderFailure}.
 */
export async function postVoiceRequest(
  operation: VoiceProviderFailure["operation"],
  endpoint: ResolvedEndpoint,
  path: string,
  body: VoiceRequestBody,
  accept: string,
  signal: AbortSignal,
): Promise<Response> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${endpoint.apiKey}`,
    accept,
    "user-agent": "loopzero-sdk-tools",
  };
  if ("json" in body) headers["content-type"] = "application/json";
  let response: Response;
  try {
    response = await endpoint.fetchImpl(`${endpoint.baseUrl}${path}`, {
      method: "POST",
      redirect: "manual",
      signal,
      headers,
      body: "json" in body ? JSON.stringify(body.json) : body.form,
    });
  } catch (err) {
    throw transportFailure(operation, err, signal, endpoint.timeoutMs);
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    throw new VoiceProviderFailure(operation, "redirect_blocked", { status: response.status });
  }
  if (!response.ok) {
    const message = await readErrorMessage(operation, response, signal);
    throw new VoiceProviderFailure(operation, STATUS_CODES[response.status] ?? "upstream_error", {
      status: response.status,
      ...(message === "" ? {} : { provider_message: message }),
    });
  }
  return response;
}

/** Map a thrown transport error to a failure: the deadline, the caller's abort, or the network. */
export function transportFailure(
  operation: VoiceProviderFailure["operation"],
  err: unknown,
  signal: AbortSignal,
  timeoutMs: number,
): VoiceProviderFailure {
  if (err instanceof VoiceProviderFailure) return err;
  const reason: unknown = signal.reason;
  if (signal.aborted && (reason as { name?: unknown } | null)?.name === "TimeoutError") {
    return new VoiceProviderFailure(operation, "timeout", { timeout_ms: timeoutMs });
  }
  if (signal.aborted) return new VoiceProviderFailure(operation, "aborted");
  const name = (err as { name?: unknown } | null)?.name;
  return new VoiceProviderFailure(operation, "fetch_failed", {
    error_name: typeof name === "string" ? name : "unknown",
  });
}

/** One deadline for the call, joined with the caller's own signal when it passed one. */
export function callSignal(timeoutMs: number, callerSignal: AbortSignal | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return callerSignal === undefined ? timeout : AbortSignal.any([timeout, callerSignal]);
}

/**
 * The whole body as bytes, refused as `too_large` once more than `limit` bytes have arrived (or the
 * declared length says so before any byte is read).
 */
export async function readBoundedBytes(
  operation: VoiceProviderFailure["operation"],
  response: Response,
  limit: number,
): Promise<Uint8Array> {
  const declared = Number(response.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel();
    throw new VoiceProviderFailure(operation, "too_large", { bytes: declared, max_bytes: limit });
  }
  if (response.body === null) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > limit) {
      await reader.cancel();
      throw new VoiceProviderFailure(operation, "too_large", {
        bytes_at_least: received,
        max_bytes: limit,
      });
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** Parse a bounded JSON body; anything that is not JSON is `invalid_response`. */
export async function readBoundedJson(
  operation: VoiceProviderFailure["operation"],
  response: Response,
  limit: number,
): Promise<unknown> {
  const text = new TextDecoder().decode(await readBoundedBytes(operation, response, limit));
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new VoiceProviderFailure(operation, "invalid_response", { reason: "body_is_not_json" });
  }
}

/**
 * The provider's own message from an error body: OpenAI and OpenRouter answer
 * `{ error: { message } }`; a plain-text body is kept as is. Cut to 300 characters.
 */
async function readErrorMessage(
  operation: VoiceProviderFailure["operation"],
  response: Response,
  signal: AbortSignal,
): Promise<string> {
  let text: string;
  try {
    text = new TextDecoder().decode(await readBoundedBytes(operation, response, ERROR_BODY_BYTES));
  } catch (err) {
    // An error body over the cap, or one cut by the deadline, is dropped: the status alone still
    // classifies the failure. Any other error is a bug and is not hidden.
    if (err instanceof VoiceProviderFailure || signal.aborted) return "";
    throw err;
  }
  try {
    const body = JSON.parse(text) as { error?: { message?: unknown } | string } | null;
    const error = body?.error;
    if (typeof error === "string") return error.slice(0, ERROR_TEXT_CHARS);
    if (typeof error?.message === "string") return error.message.slice(0, ERROR_TEXT_CHARS);
  } catch {
    // Not JSON: the text itself is the message.
  }
  return text.trim().slice(0, ERROR_TEXT_CHARS);
}

/** A media type without its parameters, lower-cased: `audio/ogg; codecs=opus` ⇒ `audio/ogg`. */
export function bareMediaType(mediaType: string): string {
  return (mediaType.split(";")[0] ?? "").trim().toLowerCase();
}
