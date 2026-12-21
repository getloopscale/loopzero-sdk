/**
 * `firecrawl_scrape`: read one web page as markdown through Firecrawl (`POST /v2/scrape`).
 *
 * Firecrawl renders the page in a browser, so a page built by JavaScript reads as well as a static
 * one, and by default it keeps only the main content (no navigation, header or footer). The URL is
 * screened before Firecrawl is called, with the checks `screenedFetch` applies: http or https only,
 * no credentials in the URL, and no host that resolves to a loopback, private, link-local, CGNAT,
 * metadata or reserved address.
 *
 * Return shape (always a JSON string):
 *   - `{ ok: true, url, final_url?, title?, status_code?, length, truncated, content }`
 *   - `{ ok: false, error: "invalid_url" | "ssrf_blocked", url, detail }` (refused, nothing sent)
 *   - `{ ok: false, error: "empty_content", url, status_code? }` (Firecrawl returned no markdown)
 *   - `{ ok: false, error: "unauthorized" | "payment_required" | "rate_limited" | "server_error" |
 *       "request_failed" | "invalid_response" | "timeout" | "fetch_failed", url, status?,
 *       retry_after_seconds?, message }`
 */

import type { CustomTool } from "loopzero-sdk";

import { Tool } from "loopzero-sdk";
import { z } from "zod";

import { truncateExtractedContent } from "./internal/char-truncation.js";
import {
  createFirecrawlClient,
  type FirecrawlClientOptions,
  firecrawlFailureResult,
  isFirecrawlApiError,
} from "./internal/firecrawl-api.js";
import { requirePositiveInteger } from "./internal/fixed-origin-client.js";
import { type PublicUrlLookup, screenPublicUrl } from "./internal/public-url.js";

const DEFAULT_MAX_CHARS = 20_000;
const DEFAULT_TIMEOUT_MS = 90_000;

/** Options of {@link createFirecrawlScrapeTool}. */
export interface CreateFirecrawlScrapeToolOptions extends FirecrawlClientOptions {
  /** Name exposed to the model (default `firecrawl_scrape`). */
  name?: string;
  /** Description exposed to the model. */
  description?: string;
  /**
   * Ceiling on the markdown returned, in characters (default 20 000). The model may ask for less
   * with `max_chars`, never for more. Cut content ends with a truncation marker and
   * `truncated: true`.
   */
  maxChars?: number;
  /** Deadline of the Firecrawl request in milliseconds (default 90 000). */
  timeoutMs?: number;
  /** DNS resolver used to screen the URL (injectable for tests). */
  lookup?: PublicUrlLookup;
}

/** Page metadata Firecrawl returns next to the markdown. */
function pageMetadata(data: Record<string, unknown> | undefined): Record<string, unknown> {
  const metadata = (data?.metadata ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (typeof metadata.url === "string") out.final_url = metadata.url;
  if (typeof metadata.title === "string") out.title = metadata.title;
  if (typeof metadata.statusCode === "number") out.status_code = metadata.statusCode;
  return out;
}

/** The answer for a scrape Firecrawl accepted: the markdown, or `empty_content` without any. */
function scrapeResult(url: string, rawData: unknown, maxChars: number): Record<string, unknown> {
  const data =
    rawData !== null && typeof rawData === "object"
      ? (rawData as Record<string, unknown>)
      : undefined;
  const metadata = pageMetadata(data);
  const markdown = typeof data?.markdown === "string" ? data.markdown : "";
  if (markdown.trim() === "") {
    return {
      ok: false,
      error: "empty_content",
      url,
      ...metadata,
      detail: "Firecrawl returned no markdown for this page",
    };
  }
  const capped = truncateExtractedContent(markdown, maxChars);
  return {
    ok: true,
    url,
    ...metadata,
    length: markdown.length,
    truncated: capped.truncated,
    content: capped.content,
  };
}

/**
 * Build the `firecrawl_scrape` tool. Throws `ConfigurationError` (`no_api_key`) at creation without
 * a key (option or `FIRECRAWL_API_KEY`), and `RangeError` for a `maxChars` or `timeoutMs` that is
 * not a positive integer. Each call costs Firecrawl credits (1 per page by Firecrawl's docs). No
 * request is retried: a 429 answer carries `retry_after_seconds` when Firecrawl sends it.
 */
export function createFirecrawlScrapeTool(opts: CreateFirecrawlScrapeToolOptions = {}): CustomTool {
  const client = createFirecrawlClient("createFirecrawlScrapeTool", opts);
  const maxChars = requirePositiveInteger(
    "createFirecrawlScrapeTool",
    "maxChars",
    opts.maxChars ?? DEFAULT_MAX_CHARS,
  );
  const timeoutMs = requirePositiveInteger(
    "createFirecrawlScrapeTool",
    "timeoutMs",
    opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  );

  return Tool.create({
    name: opts.name ?? "firecrawl_scrape",
    description:
      opts.description ??
      "Read one public web page as markdown through Firecrawl, which renders JavaScript, so it " +
        "works on single-page apps where web_fetch returns an empty shell. Returns only the main " +
        "content by default (set only_main_content false for the whole page), with title and " +
        `final URL, capped at max_chars (default and limit ${maxChars}) with a truncation marker. ` +
        "Refuses non-http(s) URLs and private, loopback and cloud metadata hosts. Each call costs " +
        "Firecrawl credits. Returns { ok, content, ... } or { ok: false, error }.",
    inputSchema: z.object({
      url: z.string().min(1).describe("The page to read (http or https)."),
      only_main_content: z
        .boolean()
        .optional()
        .describe(
          "Keep only the main content, without navigation, header and footer (default true).",
        ),
      max_chars: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(`Maximum characters of markdown to return (default and limit ${maxChars}).`),
    }),
    handler: async ({ url, only_main_content, max_chars }, ctx) => {
      const screened = await screenPublicUrl(url, opts.lookup);
      if (!screened.ok) return JSON.stringify(screened);
      let json: Record<string, unknown>;
      try {
        json = await client.request({
          operation: "scrape",
          method: "POST",
          url: `${client.baseUrl}/scrape`,
          body: { url, formats: ["markdown"], onlyMainContent: only_main_content ?? true },
          timeoutMs,
          signal: ctx?.signal,
        });
      } catch (err) {
        if (!isFirecrawlApiError(err)) throw err;
        return JSON.stringify({ ...firecrawlFailureResult(err), url });
      }
      const limit = Math.min(max_chars ?? maxChars, maxChars);
      return JSON.stringify(scrapeResult(url, json.data, limit));
    },
  });
}
