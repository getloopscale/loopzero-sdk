/**
 * `web_fetch` extraction against real pages on the public web, with the real DNS, the real SSRF
 * screen and the real redirect handling.
 *
 * Skipped unless `LOOPZERO_LIVE_WEB_FETCH=1` (the `LOOPZERO_LIVE_*` convention of
 * `hub-tools-live.test.ts`):
 *
 *   LOOPZERO_LIVE_WEB_FETCH=1 pnpm exec vitest run tests/web-fetch-extract-live.test.ts
 *
 * The pages are the ones saved as offline fixtures on 2026-12-01, so a failure here and a pass
 * offline points at the site having changed, not at the extractor.
 */

import { describe, expect, it } from "vitest";

import { createWebFetchTool } from "../src/web-fetch.js";
import { createReadableContentExtractor } from "../src/web-fetch-readable.js";
import { textHandler } from "./text-handler.js";

const live = process.env.LOOPZERO_LIVE_WEB_FETCH === "1";
const TIMEOUT = 60_000;

describe.skipIf(!live)("live: web_fetch extraction", () => {
  it("extracts_a_real_blog_post_as_markdown_with_its_byline", { timeout: TIMEOUT }, async () => {
    const run = textHandler(
      createWebFetchTool({ contentExtractor: createReadableContentExtractor() }),
    );

    const result = JSON.parse(
      await run({
        url: "https://blog.rust-lang.org/2026/11/16/enabling-parallel-frontend-on-nightly/",
        extract_mode: "markdown",
      }),
    ) as Record<string, unknown>;

    expect(result).toMatchObject({ ok: true, status_code: 200, extractor: "readability" });
    expect(result.title).toBe("Enabling the parallel frontend on nightly | Rust Blog");
    expect(String(result.byline)).toContain("Jakub Beránek");
    expect(String(result.content)).toContain("## Context");
  });

  it("extracts_a_real_docs_page_as_text_with_absolute_links", { timeout: TIMEOUT }, async () => {
    const run = textHandler(
      createWebFetchTool({ contentExtractor: createReadableContentExtractor() }),
    );

    const result = JSON.parse(
      await run({
        url: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Type",
        extract_mode: "text",
        max_chars: 2000,
      }),
    ) as Record<string, unknown>;

    expect(result).toMatchObject({ ok: true, status_code: 200, site_name: "MDN Web Docs" });
    expect(String(result.content)).toContain("(https://developer.mozilla.org/en-US/docs/");
    expect(String(result.content).length).toBeLessThanOrEqual(2000 + 200);
  });
});
