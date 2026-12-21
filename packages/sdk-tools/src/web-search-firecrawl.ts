/**
 * Firecrawl adapter for `createWebSearchTool`.
 *
 * `createFirecrawlWebSearchAdapter()` returns a `WebSearchCallback` that posts the query to
 * Firecrawl's v2 search endpoint (`POST /v2/search`) with a bearer key (`FIRECRAWL_API_KEY`) and
 * maps `data.web` to results, `description` becoming the snippet. The tool is not modified: the
 * adapter plugs into its callback seam like the Brave and Tavily ones. A failed request rejects
 * with a `FirecrawlApiError` (`firecrawl_search_failed: HTTP 402 payment_required ...`) so the
 * tool reports `search_failed`; a 200 body without `data.web` is an empty search. The host is
 * fixed, so a plain fetch is used rather than `screenedFetch`, which cannot carry the auth header.
 * The message never carries the key.
 */

import { createFirecrawlClient, type FirecrawlClientOptions } from "./internal/firecrawl-api.js";
import type { WebSearchCallback, WebSearchResult } from "./web-search.js";

const DEFAULT_TIMEOUT_MS = 90_000;

/** Options for {@link createFirecrawlWebSearchAdapter}. */
export interface CreateFirecrawlWebSearchAdapterOptions extends FirecrawlClientOptions {
  /** Deadline of one search request in milliseconds (default 90 000). */
  timeoutMs?: number;
}

interface FirecrawlWebResult {
  title?: unknown;
  url?: unknown;
  description?: unknown;
}

/**
 * Build a `WebSearchCallback` backed by Firecrawl search. Throws a typed `ConfigurationError`
 * (`no_api_key`) at creation when no key is available, and `invalid_base_url` for a `baseUrl`
 * that is not http(s). Each search costs Firecrawl credits (2 per 10 results on the default lane,
 * by Firecrawl's docs).
 */
export function createFirecrawlWebSearchAdapter(
  opts: CreateFirecrawlWebSearchAdapterOptions = {},
): WebSearchCallback {
  const client = createFirecrawlClient("createFirecrawlWebSearchAdapter", opts);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return async (query: string, maxResults: number): Promise<WebSearchResult[]> => {
    const json = await client.request({
      operation: "search",
      method: "POST",
      url: `${client.baseUrl}/search`,
      body: { query, limit: maxResults },
      timeoutMs,
    });
    const data = json.data as { web?: unknown } | null | undefined;
    const results: FirecrawlWebResult[] = Array.isArray(data?.web) ? data.web : [];
    return results.slice(0, maxResults).map((r) => ({
      title: String(r?.title ?? ""),
      url: String(r?.url ?? ""),
      snippet: String(r?.description ?? ""),
    }));
  };
}
