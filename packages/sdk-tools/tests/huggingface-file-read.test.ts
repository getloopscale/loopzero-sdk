import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { createHuggingfaceReadTool } from "../src/huggingface-read.js";
import { routedFetch, runTool, textResponse } from "./hub-recordings.js";

const HUB = "https://huggingface.co";
const DIR = join(import.meta.dirname, "fixtures", "hub-api-recordings-2026-12-01");

function recordedText(file: string): string {
  return readFileSync(join(DIR, file), "utf8");
}

function noRequests(): typeof fetch {
  return (async (url: string | URL | Request) => {
    throw new Error(`unexpected request to ${String(url)}`);
  }) as typeof fetch;
}

describe("huggingface_read — one file of a repository", () => {
  it("returns_the_recorded_config_file_text_at_the_main_revision", async () => {
    const fake = routedFetch({
      [`${HUB}/openai-community/gpt2/raw/main/config.json`]: () =>
        textResponse(recordedText("hub-model-file-config.json")),
    });
    const tool = createHuggingfaceReadTool({ fetchImpl: fake.fetchImpl });

    const { result } = await runTool(tool, {
      kind: "model",
      id: "openai-community/gpt2",
      path: "config.json",
    });

    expect(fake.calls).toHaveLength(1);
    expect(result).toMatchObject({
      ok: true,
      path: "config.json",
      revision: "main",
      url: `${HUB}/openai-community/gpt2/blob/main/config.json`,
      truncated: false,
      binary: false,
      lfs_pointer: false,
    });
    expect(JSON.parse(String(result.content))).toMatchObject({
      architectures: ["GPT2LMHeadModel"],
    });
  });

  it("reports_the_recorded_lfs_pointer_as_its_size_without_content", async () => {
    const fake = routedFetch({
      [`${HUB}/openai-community/gpt2/raw/main/model.safetensors`]: () =>
        textResponse(recordedText("hub-model-file-lfs-pointer.txt")),
    });

    const { result } = await runTool(createHuggingfaceReadTool({ fetchImpl: fake.fetchImpl }), {
      kind: "model",
      id: "openai-community/gpt2",
      path: "model.safetensors",
    });

    expect(result).toMatchObject({
      ok: true,
      content: null,
      lfs_pointer: true,
      lfs_size: 548_105_171,
    });
  });

  it("reads_a_dataset_file_at_a_revision_under_the_datasets_prefix", async () => {
    const fake = routedFetch({
      [`${HUB}/datasets/stanfordnlp/imdb/raw/v1.0/data/train.csv`]: () =>
        textResponse("a,b\n1,2\n"),
    });

    const { result } = await runTool(createHuggingfaceReadTool({ fetchImpl: fake.fetchImpl }), {
      kind: "dataset",
      id: "stanfordnlp/imdb",
      revision: "v1.0",
      path: "data/train.csv",
    });

    expect(result).toMatchObject({ ok: true, path: "data/train.csv", content: "a,b\n1,2\n" });
  });

  it("cuts_file_text_at_maxFileChars_and_flags_it", async () => {
    const fake = routedFetch({
      [`${HUB}/openai-community/gpt2/raw/main/config.json`]: () =>
        textResponse(recordedText("hub-model-file-config.json")),
    });
    const tool = createHuggingfaceReadTool({ fetchImpl: fake.fetchImpl, maxFileChars: 10 });

    const { result } = await runTool(tool, {
      kind: "model",
      id: "openai-community/gpt2",
      path: "config.json",
    });

    expect(Array.from(String(result.content))).toHaveLength(10);
    expect(result.truncated).toBe(true);
  });

  it("returns_a_file_with_a_nul_byte_as_binary_without_content", async () => {
    const fake = routedFetch({
      [`${HUB}/o/m/raw/main/blob.bin`]: () => textResponse("GGUF\u0000\u0001"),
    });

    const { result } = await runTool(createHuggingfaceReadTool({ fetchImpl: fake.fetchImpl }), {
      kind: "model",
      id: "o/m",
      path: "blob.bin",
    });

    expect(result).toMatchObject({ ok: true, binary: true, content: null });
  });

  it("maps_a_missing_file_to_not_found_with_the_hub_error_code", async () => {
    const fake = routedFetch({
      [`${HUB}/o/m/raw/main/missing.txt`]: () =>
        textResponse("Entry not found", 404, {
          "x-error-code": "EntryNotFound",
          "x-error-message": "Entry not found",
        }),
    });

    const { result } = await runTool(createHuggingfaceReadTool({ fetchImpl: fake.fetchImpl }), {
      kind: "model",
      id: "o/m",
      path: "missing.txt",
    });

    expect(result).toMatchObject({
      ok: false,
      error: "not_found",
      hub_error_code: "EntryNotFound",
      message: "Entry not found",
    });
  });

  it("refuses_a_path_with_a_dot_dot_segment_without_a_request", async () => {
    const tool = createHuggingfaceReadTool({ fetchImpl: noRequests() });

    const { result } = await runTool(tool, { kind: "model", id: "o/m", path: "a/../secret" });

    expect(result).toMatchObject({ ok: false, error: "invalid_arguments" });
  });

  it("refuses_include_card_next_to_path_without_a_request", async () => {
    const tool = createHuggingfaceReadTool({ fetchImpl: noRequests() });

    const { result } = await runTool(tool, {
      kind: "model",
      id: "o/m",
      path: "config.json",
      include_card: true,
    });

    expect(result).toMatchObject({
      ok: false,
      error: "invalid_arguments",
      reason: "include_card applies to a repository read, not to path",
    });
  });
});
