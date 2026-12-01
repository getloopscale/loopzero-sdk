/**
 * `createSearxngWebSearchAdapter` against bodies a real SearXNG instance sent on 2026-12-01
 * (`fixtures/searxng-recordings-2026-12-01/recordings.json` names the image and the request).
 * The hand-written bodies in `web-search-searxng.test.ts` pin the request; these pin the mapping
 * to the field names SearXNG actually emits.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { WebSearchResult } from "../src/web-search.js";
import { createWebSearchTool } from "../src/web-search.js";
import { createSearxngWebSearchAdapter } from "../src/web-search-searxng.js";
import { textHandler } from "./text-handler.js";

const DIR = join(import.meta.dirname, "fixtures", "searxng-recordings-2026-12-01");
const BASE = "http://127.0.0.1:8899/";

/** The fields of a SearXNG JSON answer the adapter reads, as the recording carries them. */
interface RecordedSearxngBody {
  query: string;
  results: Array<{ title: string; url: string; content: string; engine: string }>;
  unresponsive_engines: Array<[string, string]>;
}

function recordedSearch(): RecordedSearxngBody {
  return JSON.parse(readFileSync(join(DIR, "searxng-search.json"), "utf8")) as RecordedSearxngBody;
}

function serve(body: string, status: number, contentType: string) {
  return async (_url: string, _init?: RequestInit): Promise<Response> =>
    new Response(body, { status, headers: { "content-type": contentType } });
}

describe("createSearxngWebSearchAdapter — recorded answers", () => {
  it("maps_the_recorded_results_to_title_url_and_snippet", async () => {
    const body = recordedSearch();
    const fetchImpl = serve(JSON.stringify(body), 200, "application/json");

    const results = await createSearxngWebSearchAdapter({ baseUrl: BASE, fetchImpl })(
      body.query,
      3,
    );

    const expected: WebSearchResult[] = body.results.slice(0, 3).map((r) => ({
      title: r.title,
      url: r.url,
      snippet: r.content,
    }));
    expect(results).toEqual(expected);
    expect(results[0]?.url).toMatch(/^https:\/\/nodejs\.org\//);
  });

  it("rejects_an_empty_answer_that_names_unresponsive_engines", async () => {
    const body = {
      ...recordedSearch(),
      results: [],
      unresponsive_engines: [["google cse", "timeout"]],
    };
    const fetchImpl = serve(JSON.stringify(body), 200, "application/json");
    const adapter = createSearxngWebSearchAdapter({ baseUrl: BASE, fetchImpl });

    await expect(adapter("node.js runtime", 5)).rejects.toThrow(
      "searxng_search_failed: no results and unresponsive engines: google cse (timeout)",
    );
  });

  it("resolves_an_empty_answer_with_every_engine_responsive_as_no_results", async () => {
    const body = { ...recordedSearch(), results: [], unresponsive_engines: [] };
    const fetchImpl = serve(JSON.stringify(body), 200, "application/json");

    const results = await createSearxngWebSearchAdapter({ baseUrl: BASE, fetchImpl })("q", 5);

    expect(results).toEqual([]);
  });

  it("names_the_json_format_setting_when_the_instance_answers_403", async () => {
    const html = readFileSync(join(DIR, "searxng-format-disabled.html"), "utf8");
    const tool = createWebSearchTool({
      search: createSearxngWebSearchAdapter({
        baseUrl: BASE,
        fetchImpl: serve(html, 403, "text/html; charset=utf-8"),
      }),
    });

    const parsed = JSON.parse(await textHandler(tool)({ query: "node.js runtime" }));

    expect(parsed).toMatchObject({ ok: false, error: "search_failed" });
    expect(parsed.message).toBe(
      "searxng_search_failed: HTTP 403 (the instance may not enable the json format: add json to search.formats in its settings.yml)",
    );
  });
});
