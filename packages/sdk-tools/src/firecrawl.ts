/**
 * `loopzero-sdk-tools/firecrawl`: tools that read the web through Firecrawl (https://firecrawl.dev).
 *
 * ```ts
 * import { createFirecrawlCrawlTool, createFirecrawlScrapeTool } from "loopzero-sdk-tools/firecrawl";
 *
 * const tools = [createFirecrawlScrapeTool(), createFirecrawlCrawlTool({ defaultLimit: 10 })];
 * ```
 *
 * Both read the key from `FIRECRAWL_API_KEY` unless `apiKey` is passed. Web search through
 * Firecrawl is an adapter for `createWebSearchTool`, `createFirecrawlWebSearchAdapter` in
 * `loopzero-sdk-tools/web-search-adapters`, and `resolveWebSearchAdapter` picks it from the
 * environment. Kept off the package barrel like the GitHub and Hugging Face tools, so a consumer
 * that never calls Firecrawl never loads them.
 */

export {
  type CreateFirecrawlCrawlToolOptions,
  createFirecrawlCrawlTool,
  FIRECRAWL_MAX_CRAWL_LIMIT,
} from "./firecrawl-crawl.js";
export {
  type CreateFirecrawlScrapeToolOptions,
  createFirecrawlScrapeTool,
} from "./firecrawl-scrape.js";
export {
  FIRECRAWL_API_BASE_URL,
  FirecrawlApiError,
  type FirecrawlErrorCode,
  type FirecrawlFetch,
  type FirecrawlOperation,
  isFirecrawlApiError,
} from "./internal/firecrawl-api.js";
