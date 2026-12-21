---
'loopzero-sdk-tools': minor
---

Add Firecrawl support. `createFirecrawlWebSearchAdapter` in `loopzero-sdk-tools/web-search-adapters` fills `createWebSearchTool` with Firecrawl search. The new `loopzero-sdk-tools/firecrawl` entry point has `createFirecrawlScrapeTool`, which reads one page as markdown with its JavaScript rendered, and `createFirecrawlCrawlTool`, which crawls a site and returns each page as trimmed markdown. A crawl costs one Firecrawl credit per page, so it always sends a page `limit`: 25 by default and never more than 100. The entry point also exports `FirecrawlApiError` and `isFirecrawlApiError`. Both tools refuse private, loopback and non-http URLs before calling Firecrawl. A 401, 402, 429 or 5xx answer comes back as a typed error code, and no message carries the key.

`resolveWebSearchAdapter` accepts `LOOPZERO_SEARCH=firecrawl`. With `LOOPZERO_SEARCH` unset, `FIRECRAWL_API_KEY` is checked after `BRAVE_API_KEY`, `TAVILY_API_KEY` and the `LOOPZERO_SEARCH_API_URL` pair, so a setup that already resolves to a provider keeps it and Firecrawl is picked only when none of those is set. The Firecrawl key is returned in `secrets` for output masking. `WebSearchProvider` gains `"firecrawl"`, so an exhaustive `switch` over it needs a new case.
