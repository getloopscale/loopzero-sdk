/**
 * `web_fetch` extraction when its optional peers are absent or break. Each case swaps one peer
 * module for the test, so it lives in its own file and resets the module registry around it.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import type { createWebFetchTool as CreateWebFetchTool } from "../src/web-fetch.js";
import { textHandler } from "./text-handler.js";

type Opts = NonNullable<Parameters<typeof CreateWebFetchTool>[0]>;

const publicLookup: Opts["lookup"] = async () => [{ address: "93.184.215.14" }];
const article =
  "<html><head><title>Article</title></head><body><article>" +
  `<p>${"Plain prose that Readability keeps as the main content. ".repeat(12)}</p>` +
  "</article></body></html>";
const servingArticle: Opts["fetchImpl"] = async () =>
  new Response(article, { status: 200, headers: { "content-type": "text/html" } });

async function freshTool() {
  vi.resetModules();
  const { createWebFetchTool } = await import("../src/web-fetch.js");
  const { createReadableContentExtractor } = await import("../src/web-fetch-readable.js");
  return textHandler(
    createWebFetchTool({
      contentExtractor: createReadableContentExtractor(),
      lookup: publicLookup,
      fetchImpl: servingArticle,
    }),
  );
}

/**
 * Each case swaps `turndown` and must load `web-fetch` again after `vi.resetModules()`, so it pays
 * the transform of `web-fetch.ts` and its extraction peers inside the test. That cannot move to a
 * `beforeAll`: the module has to load under the case's own mock. Measured on 12 cores on
 * 2026-12-07: the first case took 1.2 s at load average 26 and went past vitest's default 5 s at
 * load 37 to 46, in 3 runs of 3 (getloopscale/loopzero-sdk#6). These cases get their own bound
 * instead of the global timeout rising for every test.
 */
const FRESH_IMPORT_TIMEOUT_MS = 30_000;

afterEach(() => {
  vi.doUnmock("turndown");
  vi.resetModules();
});

describe("web_fetch extraction engine failures", () => {
  it(
    "reports_extractor_missing_with_the_install_command_when_a_peer_cannot_load",
    async () => {
      vi.doMock("turndown", () => {
        throw new Error("Cannot find package 'turndown'");
      });
      const run = await freshTool();

      const result = JSON.parse(
        await run({ url: "https://news.test/a", extract_mode: "markdown" }),
      ) as Record<string, unknown>;

      expect(result).toMatchObject({
        ok: false,
        error: "extractor_missing",
        install: "npm install @mozilla/readability linkedom turndown",
        url: "https://news.test/a",
      });
      // vitest wraps a throwing mock factory in its own error, so only the presence of the loader's
      // message is asserted here, not its wording.
      expect(typeof result.message).toBe("string");
      expect(String(result.message)).not.toBe("");
    },
    FRESH_IMPORT_TIMEOUT_MS,
  );

  it(
    "reports_extraction_failed_with_the_renderer_message_when_rendering_throws",
    async () => {
      class ThrowingTurndown {
        turndown(): string {
          throw new Error("Maximum call stack size exceeded");
        }
      }
      vi.doMock("turndown", () => ({ default: ThrowingTurndown }));
      const run = await freshTool();

      const result = JSON.parse(
        await run({ url: "https://news.test/a", extract_mode: "markdown" }),
      ) as Record<string, unknown>;

      expect(result).toMatchObject({
        ok: false,
        error: "extraction_failed",
        message: "Maximum call stack size exceeded",
      });
    },
    FRESH_IMPORT_TIMEOUT_MS,
  );

  it(
    "does_not_load_the_peers_for_a_raw_fetch",
    async () => {
      vi.doMock("turndown", () => {
        throw new Error("Cannot find package 'turndown'");
      });
      const run = await freshTool();

      const result = JSON.parse(await run({ url: "https://news.test/a" })) as Record<
        string,
        unknown
      >;

      expect(result).toMatchObject({ ok: true, content: article });
    },
    FRESH_IMPORT_TIMEOUT_MS,
  );
});
