import { describe, expect, it } from "vitest";

import { createHuggingfaceTools } from "../src/huggingface.js";
import { createHuggingfacePapersTool } from "../src/huggingface-papers.js";
import { createHuggingfaceReadTool } from "../src/huggingface-read.js";
import { createHuggingfaceSearchTool } from "../src/huggingface-search.js";
import {
  headersOf,
  jsonResponse,
  recordedCard,
  recording,
  routedFetch,
  runTool,
  textResponse,
} from "./hub-recordings.js";

const HUB = "https://huggingface.co";
const TOKEN = "hf_test_token_never_echoed_0123456789";
const BERT_SHA = "86b5e0934494bd15c9632b12f734a8a67f723594";

function params(url: string | undefined): URLSearchParams {
  return new URL(String(url)).searchParams;
}

describe("huggingface_search", () => {
  it("maps_recorded_model_results_and_reads_has_more_from_the_link_header", async () => {
    const fake = routedFetch({
      [`${HUB}/api/models`]: () =>
        jsonResponse(recording("hub-models-search"), 200, {
          link: `<${HUB}/api/models?cursor=abc>; rel="next"`,
        }),
    });

    const { result } = await runTool(createHuggingfaceSearchTool({ fetchImpl: fake.fetchImpl }), {
      kind: "model",
      query: "bert",
      sort: "downloads",
      limit: 2,
    });

    const sent = params(fake.calls[0]?.url);
    expect(Object.fromEntries(sent)).toEqual({
      sort: "downloads",
      direction: "-1",
      limit: "2",
      search: "bert",
    });
    expect(result).toMatchObject({
      ok: true,
      kind: "model",
      query: "bert",
      total_returned: 2,
      has_more: true,
    });
    expect((result.items as Array<Record<string, unknown>>)[0]).toMatchObject({
      id: "google-bert/bert-base-uncased",
      url: `${HUB}/google-bert/bert-base-uncased`,
      downloads: 32420306,
      likes: 3098,
      pipeline_tag: "fill-mask",
      library_name: "transformers",
      created_at: "2022-03-02T23:29:04.000Z",
    });
  });

  it("maps_recorded_dataset_results_with_their_web_url", async () => {
    const fake = routedFetch({
      [`${HUB}/api/datasets`]: () => jsonResponse(recording("hub-datasets-search")),
    });

    const { result } = await runTool(createHuggingfaceSearchTool({ fetchImpl: fake.fetchImpl }), {
      kind: "dataset",
      query: "squad",
    });

    expect((result.items as Array<Record<string, unknown>>)[0]).toMatchObject({
      id: "rajpurkar/squad_v2",
      url: `${HUB}/datasets/rajpurkar/squad_v2`,
      downloads: 64690,
    });
    expect(result.has_more).toBe(false);
  });

  it("maps_recorded_space_results_and_defaults_to_trending_order", async () => {
    const fake = routedFetch({
      [`${HUB}/api/spaces`]: () => jsonResponse(recording("hub-spaces-search")),
    });

    const { result } = await runTool(createHuggingfaceSearchTool({ fetchImpl: fake.fetchImpl }), {
      kind: "space",
      author: "openai",
      filter: "gradio",
    });

    const sent = params(fake.calls[0]?.url);
    expect(sent.get("sort")).toBe("trendingScore");
    expect(sent.get("author")).toBe("openai");
    expect(sent.get("filter")).toBe("gradio");
    expect(sent.get("limit")).toBe("10");
    const first = (result.items as Array<Record<string, unknown>>)[0];
    expect(first).toMatchObject({
      id: "openai/whisper",
      url: `${HUB}/spaces/openai/whisper`,
      sdk: "gradio",
      likes: 2903,
    });
    expect(first).not.toHaveProperty("downloads");
  });

  it("maps_a_400_to_validation_failed_with_the_hub_message", async () => {
    const fake = routedFetch({
      [`${HUB}/api/models`]: () => jsonResponse({ error: "Invalid sort parameter: bogus" }, 400),
    });

    const { result } = await runTool(createHuggingfaceSearchTool({ fetchImpl: fake.fetchImpl }), {
      kind: "model",
    });

    expect(result).toEqual({
      ok: false,
      error: "validation_failed",
      kind: "model",
      status: 400,
      message: "Invalid sort parameter: bogus",
    });
  });

  it("maps_a_429_to_rate_limited_with_the_reset_from_the_ratelimit_header", async () => {
    const now = Date.UTC(2026, 11, 1, 11, 0, 0);
    const fake = routedFetch({
      [`${HUB}/api/models`]: () =>
        jsonResponse({ error: "rate limited" }, 429, {
          ratelimit: '"api";r=0;t=29',
          "ratelimit-policy": '"fixed window";"api";q=500;w=300',
        }),
    });

    const { result } = await runTool(
      createHuggingfaceSearchTool({ fetchImpl: fake.fetchImpl, now: () => now }),
      { kind: "model" },
    );

    expect(result).toEqual({
      ok: false,
      error: "rate_limited",
      kind: "model",
      status: 429,
      retry_after_seconds: 29,
      reset_at: new Date(now + 29_000).toISOString(),
    });
  });
});

describe("huggingface_read", () => {
  it("reads_recorded_model_info_and_its_card_at_the_answered_commit", async () => {
    const fake = routedFetch({
      [`${HUB}/api/models/google-bert/bert-base-uncased`]: () =>
        jsonResponse(recording("hub-model-info")),
      [`${HUB}/google-bert/bert-base-uncased/raw/${BERT_SHA}/README.md`]: () =>
        textResponse(recordedCard()),
    });
    const tool = createHuggingfaceReadTool({ fetchImpl: fake.fetchImpl, maxFiles: 3 });

    const { result } = await runTool(tool, { kind: "model", id: "google-bert/bert-base-uncased" });

    expect(fake.calls.map((c) => c.url)).toEqual([
      `${HUB}/api/models/google-bert/bert-base-uncased`,
      `${HUB}/google-bert/bert-base-uncased/raw/${BERT_SHA}/README.md`,
    ]);
    expect(result).toMatchObject({
      ok: true,
      kind: "model",
      id: "google-bert/bert-base-uncased",
      url: `${HUB}/google-bert/bert-base-uncased`,
      author: "google-bert",
      sha: BERT_SHA,
      gated: false,
      pipeline_tag: "fill-mask",
      library_name: "transformers",
      downloads: 32420306,
      files: [".gitattributes", "LICENSE", "README.md"],
      files_total: 16,
      card_data: {
        language: "en",
        tags: ["exbert"],
        license: "apache-2.0",
        datasets: ["bookcorpus", "wikipedia"],
      },
      // The recorded card is about 10,000 characters, over the default 8000.
      card_truncated: true,
    });
    expect(String(result.card).startsWith("# BERT base model (uncased)")).toBe(true);
  });

  it("cuts_the_card_at_maxCardChars", async () => {
    const fake = routedFetch({
      [`${HUB}/api/models/google-bert/bert-base-uncased`]: () =>
        jsonResponse(recording("hub-model-info")),
      [`${HUB}/google-bert/bert-base-uncased/raw/`]: () => textResponse(recordedCard()),
    });

    const { result } = await runTool(
      createHuggingfaceReadTool({ fetchImpl: fake.fetchImpl, maxCardChars: 40 }),
      {
        kind: "model",
        id: "google-bert/bert-base-uncased",
      },
    );

    expect(Array.from(String(result.card))).toHaveLength(40);
    expect(result.card_truncated).toBe(true);
  });

  it("follows_the_hubs_relative_redirect_for_a_renamed_repository_and_reads_the_card_under_the_new_id", async () => {
    const info = {
      ...(recording("hub-model-info") as Record<string, unknown>),
      id: "openai-community/gpt2",
      sha: "abc123",
    };
    const fake = routedFetch({
      [`${HUB}/api/models/gpt2`]: () =>
        new Response("Temporary Redirect. Redirecting to /api/models/openai-community/gpt2", {
          status: 307,
          headers: { location: "/api/models/openai-community/gpt2" },
        }),
      [`${HUB}/api/models/openai-community/gpt2`]: () => jsonResponse(info),
      [`${HUB}/openai-community/gpt2/raw/abc123/README.md`]: () => textResponse("# GPT-2"),
    });
    const tool = createHuggingfaceReadTool({ fetchImpl: fake.fetchImpl, token: TOKEN });

    const { result } = await runTool(tool, { kind: "model", id: "gpt2" });

    expect(fake.calls.map((c) => c.url)).toEqual([
      `${HUB}/api/models/gpt2`,
      `${HUB}/api/models/openai-community/gpt2`,
      `${HUB}/openai-community/gpt2/raw/abc123/README.md`,
    ]);
    expect(headersOf(fake.calls[1]).authorization).toBe(`Bearer ${TOKEN}`);
    expect(result).toMatchObject({ ok: true, id: "openai-community/gpt2", card: "# GPT-2" });
  });

  it("reads_a_recorded_space_with_its_runtime", async () => {
    const fake = routedFetch({
      [`${HUB}/api/spaces/openai/whisper/revision/main`]: () =>
        jsonResponse(recording("hub-space-info")),
    });

    const { result } = await runTool(createHuggingfaceReadTool({ fetchImpl: fake.fetchImpl }), {
      kind: "space",
      id: "openai/whisper",
      revision: "main",
      include_card: false,
    });

    expect(fake.calls).toHaveLength(1);
    expect(result).toMatchObject({
      ok: true,
      kind: "space",
      url: `${HUB}/spaces/openai/whisper`,
      revision: "main",
      sdk: "gradio",
      runtime_stage: "RUNNING",
      hardware: "zero-a10g",
      host: "https://openai-whisper.hf.space",
      models: ["openai/whisper-large-v3"],
    });
    expect(result).not.toHaveProperty("card");
  });

  it("reads_a_recorded_dataset_and_returns_a_null_card_when_it_has_none", async () => {
    const fake = routedFetch({
      [`${HUB}/api/datasets/rajpurkar/squad`]: () => jsonResponse(recording("hub-dataset-info")),
      [`${HUB}/datasets/rajpurkar/squad/raw/`]: () =>
        textResponse("Entry not found", 404, { "x-error-code": "EntryNotFound" }),
    });

    const { result } = await runTool(createHuggingfaceReadTool({ fetchImpl: fake.fetchImpl }), {
      kind: "dataset",
      id: "rajpurkar/squad",
    });

    expect(fake.calls[1]?.url).toContain(`${HUB}/datasets/rajpurkar/squad/raw/`);
    expect(result).toMatchObject({
      ok: true,
      kind: "dataset",
      id: "rajpurkar/squad",
      card: null,
      card_truncated: false,
    });
  });

  it("maps_the_recorded_anonymous_401_to_unauthorized_with_the_ambiguity_spelled_out", async () => {
    const fake = routedFetch({
      [`${HUB}/api/models/loopzero-nonexistent/nothing-here`]: () =>
        jsonResponse(recording("hub-missing-repository"), 401, {
          "x-error-message": "Invalid username or password.",
        }),
    });

    const { result } = await runTool(createHuggingfaceReadTool({ fetchImpl: fake.fetchImpl }), {
      kind: "model",
      id: "loopzero-nonexistent/nothing-here",
    });

    expect(result).toMatchObject({
      ok: false,
      error: "unauthorized",
      status: 401,
      message: "Invalid username or password.",
      hint: expect.stringContaining("does not exist"),
    });
  });

  it("maps_a_gated_403_to_forbidden_with_the_hub_error_code", async () => {
    const fake = routedFetch({
      [`${HUB}/api/models/org/gated`]: () =>
        jsonResponse({ error: "Access to this model is restricted" }, 403, {
          "x-error-code": "GatedRepo",
        }),
    });

    const { result, raw } = await runTool(
      createHuggingfaceReadTool({ fetchImpl: fake.fetchImpl, token: TOKEN }),
      { kind: "model", id: "org/gated" },
    );

    expect(result).toMatchObject({
      ok: false,
      error: "forbidden",
      status: 403,
      hub_error_code: "GatedRepo",
    });
    expect(raw).not.toContain(TOKEN);
  });

  it("maps_a_404_to_not_found", async () => {
    const fake = routedFetch({
      [`${HUB}/api/spaces/o/missing`]: () => jsonResponse({ error: "Repository not found" }, 404),
    });

    const { result } = await runTool(createHuggingfaceReadTool({ fetchImpl: fake.fetchImpl }), {
      kind: "space",
      id: "o/missing",
    });

    expect(result).toMatchObject({
      ok: false,
      error: "not_found",
      status: 404,
      message: "Repository not found",
    });
  });

  it("refuses_an_id_with_a_path_traversal_before_any_request", async () => {
    const fake = routedFetch({});

    const { result } = await runTool(createHuggingfaceReadTool({ fetchImpl: fake.fetchImpl }), {
      kind: "model",
      id: "../../api/whoami",
    });

    expect(fake.calls).toHaveLength(0);
    expect(result).toMatchObject({ ok: false, error: "invalid_arguments" });
  });

  it("refuses_a_redirect_off_huggingface_co", async () => {
    const fake = routedFetch({
      [`${HUB}/api/models/o/r`]: () =>
        new Response(null, { status: 307, headers: { location: "https://cdn.example/x" } }),
    });

    const { result } = await runTool(
      createHuggingfaceReadTool({ fetchImpl: fake.fetchImpl, token: TOKEN }),
      { kind: "model", id: "o/r" },
    );

    expect(fake.calls).toHaveLength(1);
    expect(result).toMatchObject({ ok: false, error: "redirect_blocked" });
  });
});

describe("huggingface_papers", () => {
  it("lists_recorded_daily_papers", async () => {
    const fake = routedFetch({
      [`${HUB}/api/daily_papers`]: () => jsonResponse(recording("hub-daily-papers")),
    });

    const { result } = await runTool(createHuggingfacePapersTool({ fetchImpl: fake.fetchImpl }), {
      date: "2026-11-30",
      limit: 2,
    });

    expect(Object.fromEntries(params(fake.calls[0]?.url))).toEqual({
      limit: "2",
      sort: "publishedAt",
      date: "2026-11-30",
    });
    expect(result).toMatchObject({ ok: true, mode: "daily", date: "2026-11-30" });
    expect((result.items as Array<Record<string, unknown>>)[0]).toMatchObject({
      arxiv_id: "2611.41846",
      url: `${HUB}/papers/2611.41846`,
    });
  });

  it("searches_recorded_papers", async () => {
    const fake = routedFetch({
      [`${HUB}/api/papers/search`]: () => jsonResponse(recording("hub-papers-search")),
    });

    const { result } = await runTool(createHuggingfacePapersTool({ fetchImpl: fake.fetchImpl }), {
      query: " attention ",
    });

    expect(params(fake.calls[0]?.url).get("q")).toBe("attention");
    const first = (result.items as Array<Record<string, unknown>>)[0];
    expect(first).toMatchObject({ arxiv_id: "1706.03762", title: "Attention Is All You Need" });
    expect((first?.authors as string[])[0]).toBe("Ashish Vaswani");
    expect(Array.from(String(first?.summary)).length).toBeLessThanOrEqual(600);
  });

  it("reads_a_recorded_paper_with_bounded_linked_repositories", async () => {
    const fake = routedFetch({
      [`${HUB}/api/papers/1706.03762`]: () => jsonResponse(recording("hub-paper-info")),
    });

    const { result } = await runTool(
      createHuggingfacePapersTool({ fetchImpl: fake.fetchImpl, maxSummaryChars: 30 }),
      { arxiv_id: "1706.03762" },
    );

    expect(result).toMatchObject({
      ok: true,
      mode: "read",
      arxiv_id: "1706.03762",
      title: "Attention Is All You Need",
      authors_total: 8,
      summary_truncated: true,
      linked_models_total: 338,
    });
    expect(Array.from(String(result.summary))).toHaveLength(30);
    expect((result.linked_models as string[]).length).toBeLessThanOrEqual(20);
  });

  it("maps_the_recorded_missing_paper_to_not_found", async () => {
    const fake = routedFetch({
      [`${HUB}/api/papers/9999.99999`]: () => jsonResponse(recording("hub-missing-paper"), 404),
    });

    const { result } = await runTool(createHuggingfacePapersTool({ fetchImpl: fake.fetchImpl }), {
      arxiv_id: "9999.99999",
    });

    expect(result).toMatchObject({
      ok: false,
      error: "not_found",
      status: 404,
      arxiv_id: "9999.99999",
    });
    expect(String(result.message)).toContain("Paper not found");
  });

  const refused: Array<[string, Record<string, unknown>]> = [
    ["arxiv_id_with_query", { arxiv_id: "1706.03762", query: "x" }],
    ["malformed_arxiv_id", { arxiv_id: "../whoami" }],
    ["date_with_query", { query: "x", date: "2026-11-30" }],
    ["impossible_month", { date: "2026-13-01" }],
    ["blank_query", { query: "   " }],
  ];
  for (const [name, input] of refused) {
    it(`refuses_${name}_before_any_request`, async () => {
      const fake = routedFetch({});

      const { result } = await runTool(
        createHuggingfacePapersTool({ fetchImpl: fake.fetchImpl }),
        input,
      );

      expect(fake.calls).toHaveLength(0);
      expect(result).toMatchObject({ ok: false, error: "invalid_arguments" });
    });
  }
});

describe("createHuggingfaceTools", () => {
  it("builds_the_three_hub_tools_with_one_shared_token", async () => {
    const fake = routedFetch({ [`${HUB}/api/daily_papers`]: () => jsonResponse([]) });

    const tools = createHuggingfaceTools({ token: TOKEN, fetchImpl: fake.fetchImpl });
    const papers = tools.find((tool) => tool.name === "huggingface_papers");
    if (papers === undefined) throw new Error("huggingface_papers missing");
    await runTool(papers, {});

    expect(tools.map((tool) => tool.name)).toEqual([
      "huggingface_search",
      "huggingface_read",
      "huggingface_papers",
    ]);
    expect(headersOf(fake.calls[0])).toEqual({
      accept: "application/json",
      "user-agent": "loopzero-sdk-tools",
      authorization: `Bearer ${TOKEN}`,
    });
  });

  it("throws_RangeError_for_a_token_with_a_control_character", () => {
    expect(() => createHuggingfaceTools({ token: "hf_\u0000x" })).toThrow(RangeError);
  });
});
