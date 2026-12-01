/**
 * `web_fetch` — built-in tool for coding agents.
 *
 * Fetches a URL via native `fetch()`. Rejects non-http(s) protocols.
 * Size-capped at 1 MB response body.
 *
 * Return shape (always a JSON string):
 *   - `{ ok: true, content, status_code, content_type }` (`extract_mode: "raw"`, the default)
 *   - `{ ok: true, extract_mode, extractor, content, status_code, content_type, final_url,
 *        length, truncated, title?, byline?, site_name?, excerpt?, published_time?, lang? }`
 *     (`extract_mode: "markdown" | "text"`, only with a `contentExtractor`, OC-63)
 *   - `{ ok: false, error: 'invalid_url' | 'fetch_failed' |
 *        'timeout' | 'too_large' | 'ssrf_blocked' | 'redirect_blocked' }`, plus, in an extraction
 *     mode, `'unsupported_content_type' | 'no_readable_content' | 'extractor_missing' |
 *     'extraction_failed'`
 */

import type { CustomTool } from "loopzero-sdk";

import { ConfigurationError, Tool } from "loopzero-sdk";
import { z } from "zod";

import {
  RedirectBlockedError,
  type ScreenedFetchOptions,
  SsrfBlockedError,
  screenedFetch,
} from "./internal/network-guard.js";

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_BODY_BYTES = 1 * 1024 * 1024; // 1 MB
const DEFAULT_MAX_EXTRACTED_CHARS = 20_000;

/** The formats an extraction renders the main content in. */
export type WebFetchExtractFormat = "markdown" | "text";

/**
 * How `web_fetch` hands the body to the model. `raw` is the body as fetched, decoded as UTF-8;
 * `markdown` and `text` go through the tool's {@link WebFetchContentExtractor}.
 */
export type WebFetchExtractMode = "raw" | WebFetchExtractFormat;

/** What `web_fetch` hands an extractor: the downloaded body, already through every network guard. */
export interface WebFetchExtractionRequest {
  readonly body: ArrayBuffer;
  /** The response's `content-type` header, when it sent one. */
  readonly contentType: string | undefined;
  /** The URL the body came from, after redirects. Relative links resolve against it. */
  readonly url: string;
  readonly format: WebFetchExtractFormat;
}

/** Why an extractor produced no content. */
export type WebFetchExtractionErrorCode =
  | "unsupported_content_type"
  | "no_readable_content"
  | "extractor_missing"
  | "extraction_failed";

/** An extractor's answer. Metadata fields are absent when the page does not declare them. */
export type WebFetchExtractionResult =
  | {
      readonly ok: true;
      /** Which extractor produced the content, as the model sees it (e.g. `readability`, `none`). */
      readonly extractor: string;
      readonly content: string;
      readonly title?: string;
      readonly byline?: string;
      readonly site_name?: string;
      readonly excerpt?: string;
      readonly published_time?: string;
      readonly lang?: string;
    }
  | {
      readonly ok: false;
      readonly error: WebFetchExtractionErrorCode;
      /** What the model can do about it. */
      readonly detail?: string;
      /** The underlying failure, for `extractor_missing` and `extraction_failed`. */
      readonly message?: string;
      /** The command that installs a missing extractor. */
      readonly install?: string;
    };

/**
 * Turns a fetched body into readable content. `loopzero-sdk-tools/web-fetch-readable` ships one
 * (`createReadableContentExtractor`, Mozilla Readability); it lives on its own subpath so the package
 * barrel stays inside its bundle budget and a consumer that never extracts never loads it.
 */
export interface WebFetchContentExtractor {
  extract(request: WebFetchExtractionRequest): Promise<WebFetchExtractionResult>;
}

/** Options of {@link createWebFetchTool}: limits, the SSRF guard, redirects and content extraction. */
export interface CreateWebFetchToolOptions {
  /** M76 — name exposed to the model. Omitted => today's literal (additive). The name is a contract:
   *  the approval key, what the model sees and what telemetry records. */
  name?: string;
  /** M76 — description exposed to the model. Omitted => today's literal (additive). */
  description?: string;
  /** Default timeout in ms. */
  defaultTimeoutMs?: number;
  /**
   * Opt out of the SSRF guard (default `false`). When `true`, requests to
   * private/loopback/link-local/metadata addresses are NOT blocked — use only for
   * trusted local-dev tooling.
   */
  allowPrivateHosts?: boolean;
  /**
   * Max redirect hops to follow (each SSRF-screened). Default 5. Set `0` to BLOCK ALL
   * redirects — a 3xx then returns `{ ok: false, error: "redirect_blocked" }` (a strict
   * no-redirect policy for untrusted, model-chosen URLs).
   */
  maxRedirects?: number;
  /**
   * Turns the body into readable content when the model passes `extract_mode: "markdown"` or
   * `"text"`. Omitted => the tool offers no `extract_mode` and behaves exactly as it did before
   * extraction existed (same schema, same description, raw body).
   */
  contentExtractor?: WebFetchContentExtractor;
  /**
   * Extraction mode when the model does not pass `extract_mode`. Default `"raw"`, the body as
   * fetched. A non-raw default requires `contentExtractor`.
   */
  defaultExtractMode?: WebFetchExtractMode;
  /**
   * Ceiling on the extracted content, in characters (default 20 000). The model may ask for less
   * with `max_chars`, never for more. Cut content ends with an explicit truncation marker and
   * `truncated: true`. Does not apply to `extract_mode: "raw"`, whose ceiling is the 1 MB body cap.
   */
  maxExtractedChars?: number;
  /** Fetch implementation (injectable for tests — drive paths with no real network). */
  fetchImpl?: ScreenedFetchOptions["fetchImpl"];
  /** DNS resolver (injectable for tests — drive the SSRF path with no real DNS). */
  lookup?: ScreenedFetchOptions["lookup"];
}

const baseInputSchema = z.object({
  url: z.string().min(1).describe("URL to fetch (http or https only)."),
  timeout_ms: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Timeout in milliseconds (default 30000)."),
});

/** The handler's input: the extraction fields exist only when a `contentExtractor` is configured. */
type WebFetchInput = z.infer<typeof baseInputSchema> & {
  extract_mode?: WebFetchExtractMode;
  max_chars?: number;
};

interface ExtractionSettings {
  readonly contentExtractor: WebFetchContentExtractor | undefined;
  readonly defaultExtractMode: WebFetchExtractMode;
  readonly maxExtractedChars: number;
}

/** Reads and validates the extraction options; a misconfiguration fails at construction. */
function resolveExtraction(opts: CreateWebFetchToolOptions | undefined): ExtractionSettings {
  const contentExtractor = opts?.contentExtractor;
  const defaultExtractMode = opts?.defaultExtractMode ?? "raw";
  const maxExtractedChars = opts?.maxExtractedChars ?? DEFAULT_MAX_EXTRACTED_CHARS;
  if (!Number.isInteger(maxExtractedChars) || maxExtractedChars < 1) {
    throw new ConfigurationError(
      `createWebFetchTool: maxExtractedChars must be a positive integer, got ${maxExtractedChars}`,
      { code: "invalid_max_extracted_chars" },
    );
  }
  if (defaultExtractMode !== "raw" && !contentExtractor) {
    throw new ConfigurationError(
      `createWebFetchTool: defaultExtractMode "${defaultExtractMode}" needs a contentExtractor ` +
        "(createReadableContentExtractor from loopzero-sdk-tools/web-fetch-readable)",
      { code: "content_extractor_required" },
    );
  }
  return { contentExtractor, defaultExtractMode, maxExtractedChars };
}

/** The default description; the extraction sentence appears only when extraction is offered. */
function describeWebFetch(extraction: ExtractionSettings): string {
  const base =
    "Fetch the contents of a URL via HTTP/HTTPS. Use only for URLs the user provided or that you " +
    "are confident help with the task; never invent or guess URLs. Rejects non-http(s) URLs and " +
    "is SSRF-guarded by default (private/loopback/link-local/cloud-metadata hosts are refused " +
    "with an ssrf_blocked error). The response body is capped at 1 MB. Returns " +
    "{ ok, content, status_code, content_type } or { ok: false, error }.";
  if (!extraction.contentExtractor) return base;
  return (
    `${base} Pass extract_mode "markdown" or "text" to get only the main content of an HTML ` +
    "page, with title, byline and site_name, capped at max_chars " +
    `(default ${extraction.maxExtractedChars}) with a truncation marker.`
  );
}

/** The input schema with `extract_mode` and `max_chars`, offered only with an extractor. */
function extractionInputSchema(extraction: ExtractionSettings) {
  return baseInputSchema.extend({
    extract_mode: z
      .enum(["raw", "markdown", "text"])
      .optional()
      .describe(
        `"raw" returns the body as fetched; "markdown" or "text" return the readable main ` +
          "content of an HTML page with its title, byline and site name " +
          `(default "${extraction.defaultExtractMode}").`,
      ),
    max_chars: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        `For markdown/text: maximum characters of content to return (default and limit ${extraction.maxExtractedChars}).`,
      ),
  });
}

/**
 * Build the `web_fetch` tool: retrieve one URL over HTTP or HTTPS and hand the model the body as
 * text. Every option is optional — `createWebFetchTool()` gives an SSRF-guarded fetch with a
 * 30-second timeout.
 *
 * The body is decoded as UTF-8 whatever the content type says, so a PDF or an image comes back as
 * mojibake rather than an error: check `content_type` before trusting `content`. The 1 MB body cap is
 * fixed rather than an option, and is enforced twice — against `content-length` when the server sends
 * one, then against the bytes actually downloaded.
 *
 * The SSRF guard screens the resolved ADDRESS rather than the hostname, and screens every redirect
 * hop again. `maxRedirects: 0` refuses any 3xx outright with `redirect_blocked`, which is the strict
 * setting for a URL the model chose itself. `allowPrivateHosts: true` disables the guard entirely,
 * and with a model-supplied URL that is enough to reach a cloud metadata endpoint — it is for local
 * development against your own services, not for production.
 *
 * Refusals: `invalid_url` (unparseable, or a scheme other than http/https), `ssrf_blocked`,
 * `redirect_blocked`, `too_large`, `timeout`, `fetch_failed`. A 4xx or 5xx is NOT a refusal — it
 * returns `ok: true` with the body and `status_code`, so check the status.
 */
export function createWebFetchTool(opts?: CreateWebFetchToolOptions): CustomTool {
  const defaultTimeoutMs = opts?.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  const allowPrivateHosts = opts?.allowPrivateHosts ?? false;
  const maxRedirects = opts?.maxRedirects;
  const fetchImpl = opts?.fetchImpl;
  const lookup = opts?.lookup;
  const extraction = resolveExtraction(opts);
  const { contentExtractor, defaultExtractMode, maxExtractedChars } = extraction;

  return Tool.create({
    name: opts?.name ?? "web_fetch",
    description: opts?.description ?? describeWebFetch(extraction),
    inputSchema: contentExtractor ? extractionInputSchema(extraction) : baseInputSchema,
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: fetch with guards
    handler: async (input: WebFetchInput) => {
      const { url, timeout_ms, extract_mode, max_chars } = input;
      // Validate protocol
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        return JSON.stringify({ ok: false, error: "invalid_url", url });
      }

      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return JSON.stringify({
          ok: false,
          error: "invalid_url",
          url,
          detail: "only http and https protocols allowed",
        });
      }

      const timeoutMs = timeout_ms ?? defaultTimeoutMs;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const response = await screenedFetch(url, {
          signal: controller.signal,
          allowPrivateHosts,
          ...(maxRedirects !== undefined ? { maxRedirects } : {}),
          ...(fetchImpl ? { fetchImpl } : {}),
          ...(lookup ? { lookup } : {}),
        });
        clearTimeout(timer);

        // Check content-length header before downloading
        const contentLength = response.headers.get("content-length");
        if (contentLength && Number(contentLength) > MAX_BODY_BYTES) {
          return JSON.stringify({
            ok: false,
            error: "too_large",
            url,
            size: Number(contentLength),
            limit: MAX_BODY_BYTES,
          });
        }

        const buffer = await response.arrayBuffer();
        if (buffer.byteLength > MAX_BODY_BYTES) {
          return JSON.stringify({
            ok: false,
            error: "too_large",
            url,
            size: buffer.byteLength,
            limit: MAX_BODY_BYTES,
          });
        }

        const contentType = response.headers.get("content-type") ?? undefined;
        const mode = extract_mode ?? defaultExtractMode;
        if (mode !== "raw" && contentExtractor) {
          return JSON.stringify(
            await extractBody(contentExtractor, {
              buffer,
              contentType,
              mode,
              requestedUrl: url,
              finalUrl: response.url !== "" ? response.url : url,
              statusCode: response.status,
              maxChars: Math.min(max_chars ?? maxExtractedChars, maxExtractedChars),
            }),
          );
        }

        const content = new TextDecoder("utf-8").decode(buffer);

        return JSON.stringify({
          ok: true,
          content,
          status_code: response.status,
          content_type: contentType,
        });
      } catch (err) {
        clearTimeout(timer);
        if (err instanceof RedirectBlockedError) {
          return JSON.stringify({ ok: false, error: "redirect_blocked", url, reason: err.message });
        }
        if (err instanceof SsrfBlockedError) {
          return JSON.stringify({ ok: false, error: "ssrf_blocked", url, reason: err.message });
        }
        const e = err as { name?: string; message?: string };
        if (e.name === "AbortError") {
          return JSON.stringify({ ok: false, error: "timeout", url, timeout_ms: timeoutMs });
        }
        return JSON.stringify({
          ok: false,
          error: "fetch_failed",
          url,
          message: e.message ?? "unknown",
        });
      }
    },
  });
}

/** The marker appended to cut content. It names both sizes so the model knows what it lost. */
function truncationMarker(shown: number, total: number): string {
  return `\n\n[content truncated: showing the first ${shown} of ${total} characters; call again with a larger max_chars, up to the tool's limit, to read more]`;
}

/**
 * Cuts `content` to `maxChars` characters and appends {@link truncationMarker}. The cut never splits
 * a UTF-16 surrogate pair.
 */
function truncateExtractedContent(
  content: string,
  maxChars: number,
): { readonly content: string; readonly truncated: boolean } {
  if (content.length <= maxChars) return { content, truncated: false };
  let end = maxChars;
  const last = content.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return {
    content: content.slice(0, end) + truncationMarker(end, content.length),
    truncated: true,
  };
}

interface ExtractBodyInput {
  readonly buffer: ArrayBuffer;
  readonly contentType: string | undefined;
  readonly mode: WebFetchExtractFormat;
  readonly requestedUrl: string;
  readonly finalUrl: string;
  readonly statusCode: number;
  readonly maxChars: number;
}

/**
 * The `markdown` / `text` path: run the extractor, cap its content. An extractor that throws instead
 * of answering is reported as `extraction_failed` with its message, never as a fetch failure.
 */
async function extractBody(
  extractor: WebFetchContentExtractor,
  input: ExtractBodyInput,
): Promise<Record<string, unknown>> {
  const context = { status_code: input.statusCode, content_type: input.contentType };
  let result: WebFetchExtractionResult;
  try {
    result = await extractor.extract({
      body: input.buffer,
      contentType: input.contentType,
      url: input.finalUrl,
      format: input.mode,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    result = { ok: false, error: "extraction_failed", message };
  }
  if (!result.ok) return { ...result, url: input.requestedUrl, ...context };
  const { ok: _ok, extractor: extractorName, content: fullContent, ...metadata } = result;
  const capped = truncateExtractedContent(fullContent, input.maxChars);
  return {
    ok: true,
    extract_mode: input.mode,
    extractor: extractorName,
    ...context,
    final_url: input.finalUrl,
    ...metadata,
    length: fullContent.length,
    truncated: capped.truncated,
    content: capped.content,
  };
}
