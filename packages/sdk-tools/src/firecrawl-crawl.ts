/**
 * `firecrawl_crawl`: crawl a site through Firecrawl and return each page as trimmed markdown.
 *
 * The tool starts a crawl (`POST /v2/crawl`), polls its status (`GET /v2/crawl/{id}`) until it
 * completes, fails or the deadline passes, and follows the status `next` links while they stay on
 * the Firecrawl origin. Firecrawl charges one credit per page, so every crawl carries a page
 * `limit`: 25 by default, never more than {@link FIRECRAWL_MAX_CRAWL_LIMIT}, and a factory option
 * can only lower that ceiling. The start URL is screened like `firecrawl_scrape`'s.
 *
 * Every outcome is explicit:
 *   - `{ ok: true, status: "completed", crawl_id, page_count, limit, total?, completed?,
 *       credits_used?, partial, partial_reason?, pages }`; `partial` is true when Firecrawl
 *       attempted more pages than it scraped, or when a further page of results was not read.
 *   - `{ ok: false, error: "empty_crawl", ... }` when the crawl completed with no page.
 *   - `{ ok: false, error: "crawl_failed", status, ..., pages }` for a failed or cancelled crawl,
 *       with whatever pages it scraped first.
 *   - `{ ok: false, error: "crawl_timeout", status, cancelled, ..., pages }` when the deadline
 *       passed: the tool asks Firecrawl to cancel the crawl so it stops spending credits, and says
 *       whether that worked.
 *   - `{ ok: false, error: <Firecrawl error code>, crawl_id?, ... }` when a request failed
 *       (`unauthorized`, `payment_required`, `rate_limited`, `server_error`, ...).
 *   - `{ ok: false, error: "invalid_url" | "ssrf_blocked", url, detail }`, refused before any call.
 * `total`, `completed` and `credits_used` are reported whenever Firecrawl's status sends them.
 */

import { setTimeout as sleep } from "node:timers/promises";

import type { CustomTool } from "loopzero-sdk";

import { ConfigurationError, Tool } from "loopzero-sdk";
import { z } from "zod";

import { truncateExtractedContent } from "./internal/char-truncation.js";
import {
  createFirecrawlClient,
  type FirecrawlApiError,
  type FirecrawlClient,
  type FirecrawlClientOptions,
  firecrawlFailureResult,
  isFirecrawlApiError,
} from "./internal/firecrawl-api.js";
import { requirePositiveInteger } from "./internal/fixed-origin-client.js";
import { type PublicUrlLookup, screenPublicUrl } from "./internal/public-url.js";

/** The most pages one crawl may ask for. Firecrawl charges one credit per page. */
export const FIRECRAWL_MAX_CRAWL_LIMIT = 100;
const DEFAULT_LIMIT = 25;
const DEFAULT_MAX_CHARS_PER_PAGE = 3_000;
const DEFAULT_TIMEOUT_MS = 180_000;
const DEFAULT_POLL_INTERVAL_MS = 2_000;
const REQUEST_TIMEOUT_MS = 60_000;

/** Options of {@link createFirecrawlCrawlTool}. */
export interface CreateFirecrawlCrawlToolOptions extends FirecrawlClientOptions {
  /** Name exposed to the model (default `firecrawl_crawl`). */
  name?: string;
  /** Description exposed to the model. */
  description?: string;
  /** Pages per crawl when the model passes no `limit` (default 25, at most `maxLimit`). */
  defaultLimit?: number;
  /** Ceiling on `limit` (default and maximum {@link FIRECRAWL_MAX_CRAWL_LIMIT}). */
  maxLimit?: number;
  /** Ceiling on the markdown kept per page, in characters (default 3 000). */
  maxCharsPerPage?: number;
  /** Deadline of the whole crawl, start to last page, in milliseconds (default 180 000). */
  timeoutMs?: number;
  /** Wait between two status reads in milliseconds (default 2 000). */
  pollIntervalMs?: number;
  /** DNS resolver used to screen the start URL (injectable for tests). */
  lookup?: PublicUrlLookup;
}

interface CrawlSettings {
  readonly client: FirecrawlClient;
  readonly defaultLimit: number;
  readonly maxLimit: number;
  readonly maxCharsPerPage: number;
  readonly timeoutMs: number;
  readonly pollIntervalMs: number;
}

const FACTORY = "createFirecrawlCrawlTool";

function resolveSettings(opts: CreateFirecrawlCrawlToolOptions): CrawlSettings {
  const maxLimit = requirePositiveInteger(
    FACTORY,
    "maxLimit",
    opts.maxLimit ?? FIRECRAWL_MAX_CRAWL_LIMIT,
  );
  const defaultLimit = requirePositiveInteger(
    FACTORY,
    "defaultLimit",
    opts.defaultLimit ?? Math.min(DEFAULT_LIMIT, maxLimit),
  );
  if (maxLimit > FIRECRAWL_MAX_CRAWL_LIMIT || defaultLimit > maxLimit) {
    throw new ConfigurationError(
      `${FACTORY}: defaultLimit (${defaultLimit}) must not exceed maxLimit (${maxLimit}), and maxLimit must not exceed ${FIRECRAWL_MAX_CRAWL_LIMIT} pages.`,
      { code: "crawl_limit_too_high" },
    );
  }
  return {
    client: createFirecrawlClient(FACTORY, opts),
    defaultLimit,
    maxLimit,
    maxCharsPerPage: requirePositiveInteger(
      FACTORY,
      "maxCharsPerPage",
      opts.maxCharsPerPage ?? DEFAULT_MAX_CHARS_PER_PAGE,
    ),
    timeoutMs: requirePositiveInteger(FACTORY, "timeoutMs", opts.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    pollIntervalMs: requirePositiveInteger(
      FACTORY,
      "pollIntervalMs",
      opts.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
    ),
  };
}

/** One crawled page as the model sees it. */
interface CrawledPage {
  url?: string;
  title?: string;
  length: number;
  truncated: boolean;
  content: string;
}

function toPages(data: unknown, maxChars: number): CrawledPage[] {
  if (!Array.isArray(data)) return [];
  return data.map((item: Record<string, unknown> | null) => {
    const metadata = (item?.metadata ?? {}) as Record<string, unknown>;
    const markdown = typeof item?.markdown === "string" ? item.markdown : "";
    const url = metadata.sourceURL ?? metadata.url;
    const capped = truncateExtractedContent(markdown, maxChars);
    return {
      ...(typeof url === "string" ? { url } : {}),
      ...(typeof metadata.title === "string" ? { title: metadata.title } : {}),
      length: markdown.length,
      truncated: capped.truncated,
      content: capped.content,
    };
  });
}

/** `total`, `completed` and `credits_used`, each only when Firecrawl sent a number. */
function progress(status: Record<string, unknown> | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  if (typeof status?.total === "number") out.total = status.total;
  if (typeof status?.completed === "number") out.completed = status.completed;
  if (typeof status?.creditsUsed === "number") out.credits_used = status.creditsUsed;
  return out;
}

interface CrawlRun {
  readonly settings: CrawlSettings;
  readonly crawlId: string;
  readonly statusUrl: string;
  readonly limit: number;
  readonly maxChars: number;
  readonly deadline: number;
  readonly signal: AbortSignal | undefined;
}

function requestTimeout(run: CrawlRun): number {
  return Math.max(1, Math.min(REQUEST_TIMEOUT_MS, run.deadline - Date.now()));
}

type Result = Record<string, unknown>;

/** Run one Firecrawl request; a {@link FirecrawlApiError} is returned, anything else rethrown. */
async function attempt<T>(request: () => Promise<T>): Promise<T | FirecrawlApiError> {
  try {
    return await request();
  } catch (err) {
    if (isFirecrawlApiError(err)) return err;
    throw err;
  }
}

function getStatus(run: CrawlRun, url: string): Promise<Result | FirecrawlApiError> {
  return attempt(() =>
    run.settings.client.request({
      operation: "crawl",
      method: "GET",
      url,
      timeoutMs: requestTimeout(run),
      signal: run.signal,
    }),
  );
}

/** The `next` link as a URL on the Firecrawl origin, or why it cannot be followed. */
function nextTarget(next: string, origin: string): URL | string {
  let target: URL;
  try {
    target = new URL(next);
  } catch {
    return "Firecrawl sent an invalid next link; the remaining pages were not read";
  }
  return target.origin === origin
    ? target
    : "the next link leaves the Firecrawl origin, so it was not followed";
}

/**
 * Append the result pages behind the status `next` links until `limit` pages are held. Returns why
 * the remaining pages were not read, or undefined when nothing was left out.
 */
async function readNextPages(
  run: CrawlRun,
  first: Result,
  pages: CrawledPage[],
): Promise<string | undefined> {
  let next = typeof first.next === "string" ? first.next : undefined;
  while (next !== undefined && pages.length < run.limit) {
    const target = nextTarget(next, run.settings.client.origin);
    if (typeof target === "string") return target;
    const more = await getStatus(run, target.toString());
    if (isFirecrawlApiError(more)) {
      return `reading the next page of results failed: ${more.message}`;
    }
    pages.push(...toPages(more.data, run.maxChars));
    next = typeof more.next === "string" ? more.next : undefined;
  }
  return undefined;
}

function missedPages(counts: Record<string, number>): string | undefined {
  const { total, completed } = counts;
  if (total === undefined || completed === undefined || completed >= total) return undefined;
  return `Firecrawl scraped ${completed} of ${total} pages it attempted`;
}

/** The answer for a completed crawl: its pages, or `empty_crawl` when there are none. */
async function readCompleted(run: CrawlRun, status: Result): Promise<Result> {
  const pages = toPages(status.data, run.maxChars);
  const counts = progress(status);
  const partialReason = (await readNextPages(run, status, pages)) ?? missedPages(counts);
  const kept = pages.slice(0, run.limit);
  if (kept.length === 0) {
    return {
      ok: false,
      error: "empty_crawl",
      crawl_id: run.crawlId,
      ...counts,
      detail:
        "the crawl completed without any page; check the URL, include_paths, exclude_paths and " +
        "whether robots.txt allows crawling",
    };
  }
  return {
    ok: true,
    status: "completed",
    crawl_id: run.crawlId,
    page_count: kept.length,
    limit: run.limit,
    ...counts,
    partial: partialReason !== undefined,
    ...(partialReason === undefined ? {} : { partial_reason: partialReason }),
    pages: kept,
  };
}

/** Ask Firecrawl to stop a crawl. True when it confirmed. */
async function cancel(run: CrawlRun): Promise<boolean> {
  const answer = await attempt(() =>
    run.settings.client.request({
      operation: "crawl",
      method: "DELETE",
      url: run.statusUrl,
      timeoutMs: REQUEST_TIMEOUT_MS,
    }),
  );
  return !isFirecrawlApiError(answer);
}

/** The answer for a crawl that is not completed: failed, cancelled or out of time. */
async function unfinished(run: CrawlRun, state: string, status: Result): Promise<Result> {
  const pages = toPages(status.data, run.maxChars).slice(0, run.limit);
  const scraped = { ...progress(status), page_count: pages.length, pages };
  if (state === "failed" || state === "cancelled") {
    return { ok: false, error: "crawl_failed", status: state, crawl_id: run.crawlId, ...scraped };
  }
  const cancelled = await cancel(run);
  return {
    ok: false,
    error: "crawl_timeout",
    status: state,
    crawl_id: run.crawlId,
    timeout_ms: run.settings.timeoutMs,
    cancelled,
    detail: cancelled
      ? "the crawl did not finish in time and was cancelled; the pages scraped so far are below"
      : "the crawl did not finish in time and could not be cancelled, so it may keep spending credits up to its limit",
    ...scraped,
  };
}

/** The answer a status leads to, or undefined while the crawl is running and time is left. */
function settle(run: CrawlRun, status: Result): Promise<Result> | undefined {
  const state = typeof status.status === "string" ? status.status : "unknown";
  if (state === "completed") return readCompleted(run, status);
  const finished = state === "failed" || state === "cancelled";
  if (finished || Date.now() + run.settings.pollIntervalMs > run.deadline) {
    return unfinished(run, state, status);
  }
  return undefined;
}

/** Read the crawl status until it completes, fails or the deadline passes. */
async function poll(run: CrawlRun): Promise<Result> {
  const { pollIntervalMs } = run.settings;
  let lastProgress: Record<string, number> = {};
  for (;;) {
    const status = await getStatus(run, run.statusUrl);
    if (isFirecrawlApiError(status)) {
      return { ...firecrawlFailureResult(status), crawl_id: run.crawlId, ...lastProgress };
    }
    lastProgress = progress(status);
    const answer = await settle(run, status);
    if (answer !== undefined) return answer;
    await sleep(pollIntervalMs, undefined, run.signal ? { signal: run.signal } : undefined);
  }
}

interface CrawlInput {
  url: string;
  limit?: number | undefined;
  include_paths?: string[] | undefined;
  exclude_paths?: string[] | undefined;
  max_chars_per_page?: number | undefined;
}

/** Start the crawl. Returns its id, or the failure answer. */
async function startCrawl(
  settings: CrawlSettings,
  input: CrawlInput,
  limit: number,
  signal: AbortSignal | undefined,
): Promise<string | Result> {
  const { client } = settings;
  const start = await attempt(() =>
    client.request({
      operation: "crawl",
      method: "POST",
      url: `${client.baseUrl}/crawl`,
      body: {
        url: input.url,
        limit,
        scrapeOptions: { formats: ["markdown"], onlyMainContent: true },
        ...(input.include_paths ? { includePaths: input.include_paths } : {}),
        ...(input.exclude_paths ? { excludePaths: input.exclude_paths } : {}),
      },
      timeoutMs: Math.min(REQUEST_TIMEOUT_MS, settings.timeoutMs),
      signal,
    }),
  );
  if (isFirecrawlApiError(start)) return { ...firecrawlFailureResult(start), url: input.url };
  if (typeof start.id === "string" && start.id !== "") return start.id;
  return {
    ok: false,
    error: "invalid_response",
    url: input.url,
    detail: "Firecrawl accepted the crawl without returning its id",
  };
}

/** Screen the URL, start the crawl and poll it to an answer. */
async function runCrawl(
  settings: CrawlSettings,
  lookup: PublicUrlLookup | undefined,
  input: CrawlInput,
  signal: AbortSignal | undefined,
): Promise<Result> {
  const screened = await screenPublicUrl(input.url, lookup);
  if (!screened.ok) return { ...screened };
  const startedAt = Date.now();
  const limit = Math.min(input.limit ?? settings.defaultLimit, settings.maxLimit);
  const crawlId = await startCrawl(settings, input, limit, signal);
  if (typeof crawlId !== "string") return crawlId;
  return poll({
    settings,
    crawlId,
    statusUrl: `${settings.client.baseUrl}/crawl/${encodeURIComponent(crawlId)}`,
    limit,
    maxChars: Math.min(
      input.max_chars_per_page ?? settings.maxCharsPerPage,
      settings.maxCharsPerPage,
    ),
    deadline: startedAt + settings.timeoutMs,
    signal,
  });
}

/**
 * Build the `firecrawl_crawl` tool. Throws `ConfigurationError` at creation without a key (option
 * or `FIRECRAWL_API_KEY`), for a `maxLimit` above {@link FIRECRAWL_MAX_CRAWL_LIMIT} or a
 * `defaultLimit` above `maxLimit` (`crawl_limit_too_high`); `RangeError` for a non-positive number.
 * No request is retried; status polls are spaced by `pollIntervalMs`.
 */
export function createFirecrawlCrawlTool(opts: CreateFirecrawlCrawlToolOptions = {}): CustomTool {
  const settings = resolveSettings(opts);
  const { defaultLimit, maxLimit, maxCharsPerPage } = settings;

  return Tool.create({
    name: opts.name ?? "firecrawl_crawl",
    description:
      opts.description ??
      "Crawl a public website through Firecrawl and return its pages as markdown, each trimmed to " +
        `max_chars_per_page (default and limit ${maxCharsPerPage}). Costs one Firecrawl credit per ` +
        `page: limit defaults to ${defaultLimit} and cannot exceed ${maxLimit}, so ask for only ` +
        "the pages you need and narrow with include_paths or exclude_paths (regex on the URL path). " +
        "Use firecrawl_scrape to read a single page. Waits for the crawl to finish; reports pages, " +
        "credits used, and partial, failed or timed-out crawls explicitly. Refuses non-http(s) URLs " +
        "and private, loopback and cloud metadata hosts. Returns { ok, pages, ... } or { ok: false, error }.",
    inputSchema: z.object({
      url: z.string().min(1).describe("Start URL of the crawl (http or https)."),
      limit: z
        .number()
        .int()
        .positive()
        .max(maxLimit)
        .optional()
        .describe(
          `Maximum pages to crawl, one credit each (default ${defaultLimit}, max ${maxLimit}).`,
        ),
      include_paths: z
        .array(z.string().min(1))
        .optional()
        .describe("Only crawl URL paths matching one of these regexes, e.g. ^/blog/.*"),
      exclude_paths: z
        .array(z.string().min(1))
        .optional()
        .describe("Skip URL paths matching one of these regexes."),
      max_chars_per_page: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(`Characters of markdown kept per page (default and limit ${maxCharsPerPage}).`),
    }),
    handler: async (input, ctx) =>
      JSON.stringify(await runCrawl(settings, opts.lookup, input, ctx?.signal)),
  });
}
