/**
 * The SearXNG adapter against a real SearXNG instance, with no fake in between.
 *
 * Skipped unless `LOOPZERO_LIVE_SEARXNG=1` (the `LOOPZERO_LIVE_*` convention of
 * `hub-tools-live.test.ts`) and `SEARXNG_BASE_URL` names the instance. The instance must enable
 * the json format (`search.formats: [html, json]` in its settings.yml). A local one:
 *
 *   docker run -d --name loopzero-searxng-live -p 127.0.0.1:8899:8080 \
 *     -v "$PWD/settings.yml:/etc/searxng/settings.yml:ro" searxng/searxng:2026.11.30-ac80ddb03
 *   LOOPZERO_LIVE_SEARXNG=1 SEARXNG_BASE_URL=http://127.0.0.1:8899 pnpm exec vitest run \
 *     tests/web-search-searxng-live.test.ts
 *
 * SearXNG queries its upstream engines on every call, so the suite sends one query.
 */

import { describe, expect, it } from "vitest";

import { createWebSearchTool } from "../src/web-search.js";
import { createSearxngWebSearchAdapter } from "../src/web-search-searxng.js";
import { textHandler } from "./text-handler.js";

const baseUrl = (process.env.SEARXNG_BASE_URL ?? "").trim();
const live = process.env.LOOPZERO_LIVE_SEARXNG === "1" && baseUrl !== "";
const TIMEOUT = 60_000;

describe.skipIf(!live)("live: SearXNG web search", () => {
  it("returns_real_results_for_a_query_through_web_search", { timeout: TIMEOUT }, async () => {
    const tool = createWebSearchTool({ search: createSearxngWebSearchAdapter({ baseUrl }) });

    const parsed = JSON.parse(
      await textHandler(tool)({ query: "node.js runtime", max_results: 5 }),
    ) as { ok: boolean; count: number; results: Array<{ title: string; url: string }> };

    expect(parsed.ok).toBe(true);
    expect(parsed.count).toBe(5);
    for (const result of parsed.results) {
      expect(result.title).not.toBe("");
      expect(new URL(result.url).protocol).toMatch(/^https?:$/);
    }
    expect(parsed.results.some((r) => new URL(r.url).hostname === "nodejs.org")).toBe(true);
  });
});
