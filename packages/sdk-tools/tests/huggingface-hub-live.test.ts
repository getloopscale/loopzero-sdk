/**
 * The Hugging Face Hub tools against the public Hub API without a token: one call per surface
 * OpenClaw's optional Hub tools name (models, datasets, Spaces, papers) plus the file read.
 *
 * Skipped unless `LOOPZERO_LIVE_HUGGINGFACE=1` (the `LOOPZERO_LIVE_*` convention of
 * `hub-tools-live.test.ts`). It spends 7 of the 500 anonymous requests per 5 minutes the Hub allows
 * one IP, against repositories and a paper that do not change.
 */

import { describe, expect, it } from "vitest";

import { createHuggingfacePapersTool } from "../src/huggingface-papers.js";
import { createHuggingfaceReadTool } from "../src/huggingface-read.js";
import { createHuggingfaceSearchTool } from "../src/huggingface-search.js";
import { runTool } from "./hub-recordings.js";

const live = process.env.LOOPZERO_LIVE_HUGGINGFACE === "1";
const TIMEOUT = 60_000;

describe.skipIf(!live)("live: Hugging Face Hub without a token", () => {
  it("reads_a_model_config_file_following_the_rename_redirect", { timeout: TIMEOUT }, async () => {
    const { result } = await runTool(createHuggingfaceReadTool(), {
      kind: "model",
      id: "gpt2",
      path: "config.json",
    });

    expect(result).toMatchObject({ ok: true, lfs_pointer: false, truncated: false });
    expect(JSON.parse(String(result.content))).toMatchObject({ model_type: "gpt2" });
  });

  it("reports_model_weights_as_an_lfs_pointer_with_their_size", { timeout: TIMEOUT }, async () => {
    const { result } = await runTool(createHuggingfaceReadTool(), {
      kind: "model",
      id: "openai-community/gpt2",
      path: "model.safetensors",
    });

    expect(result).toMatchObject({ ok: true, content: null, lfs_pointer: true });
    expect(Number(result.lfs_size)).toBeGreaterThan(100_000_000);
  });

  it("reports_a_missing_file_as_not_found", { timeout: TIMEOUT }, async () => {
    const { result } = await runTool(createHuggingfaceReadTool(), {
      kind: "model",
      id: "openai-community/gpt2",
      path: "no-such-file-for-a-live-test.txt",
    });

    expect(result).toMatchObject({
      ok: false,
      error: "not_found",
      hub_error_code: "EntryNotFound",
    });
  });

  it("searches_datasets", { timeout: TIMEOUT }, async () => {
    const { result } = await runTool(createHuggingfaceSearchTool(), {
      kind: "dataset",
      query: "imdb",
      sort: "downloads",
      limit: 5,
    });

    expect(result).toMatchObject({ ok: true, kind: "dataset" });
    expect((result.items as Array<Record<string, unknown>>).map((item) => item.id)).toContain(
      "stanfordnlp/imdb",
    );
  });

  it("searches_spaces", { timeout: TIMEOUT }, async () => {
    const { result } = await runTool(createHuggingfaceSearchTool(), {
      kind: "space",
      query: "whisper",
      limit: 3,
    });

    expect(result).toMatchObject({ ok: true, kind: "space" });
    expect((result.items as unknown[]).length).toBeGreaterThan(0);
  });

  it("reads_a_dataset_card", { timeout: TIMEOUT }, async () => {
    const { result } = await runTool(createHuggingfaceReadTool({ maxCardChars: 300 }), {
      kind: "dataset",
      id: "stanfordnlp/imdb",
    });

    expect(result).toMatchObject({ ok: true, kind: "dataset", id: "stanfordnlp/imdb" });
  });

  it("searches_papers", { timeout: TIMEOUT }, async () => {
    const { result } = await runTool(createHuggingfacePapersTool(), {
      query: "attention is all you need",
      limit: 3,
    });

    expect(result).toMatchObject({ ok: true, mode: "search" });
    expect((result.items as unknown[]).length).toBeGreaterThan(0);
  });
});
