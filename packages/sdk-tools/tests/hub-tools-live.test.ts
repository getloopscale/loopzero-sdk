/**
 * The GitHub and Hugging Face Hub tools against the real public APIs, with no fake in between.
 *
 * Skipped unless `LOOPZERO_LIVE_HUB_TOOLS=1` (the `LOOPZERO_LIVE_*` convention of
 * `packages/sdk/tests/integration/real-llm/on-demand-catalogs-real.test.ts`). The anonymous GitHub
 * suite spends 6 of the 60 requests per hour GitHub allows one IP, against `nodejs/node`, whose
 * tag `v22.12.0` and pull request #50000 do not change. `LOOPZERO_LIVE_GITHUB_TOKEN` adds the
 * authenticated checks (code search needs a token); it is read here and never printed.
 */

import { describe, expect, it } from "vitest";

import { createGithubReadTool } from "../src/github-read.js";
import { createGithubSearchTool } from "../src/github-search.js";
import { createHuggingfacePapersTool } from "../src/huggingface-papers.js";
import { createHuggingfaceReadTool } from "../src/huggingface-read.js";
import { createHuggingfaceSearchTool } from "../src/huggingface-search.js";
import { runTool } from "./hub-recordings.js";

const live = process.env.LOOPZERO_LIVE_HUB_TOOLS === "1";
const githubToken = (process.env.LOOPZERO_LIVE_GITHUB_TOKEN ?? "").trim();
const TIMEOUT = 60_000;

describe.skipIf(!live)("live: GitHub REST without a token", () => {
  it("reads_a_file_of_nodejs_node_at_a_release_tag", { timeout: TIMEOUT }, async () => {
    const tool = createGithubReadTool({ maxFileChars: 2000 });

    const { result } = await runTool(tool, {
      url: "https://github.com/nodejs/node/blob/v22.12.0/README.md",
    });

    expect(result).toMatchObject({
      ok: true,
      kind: "file",
      path: "README.md",
      ref: "v22.12.0",
      binary: false,
      truncated: true,
    });
    expect(String(result.content)).toContain("Node.js");
  });

  it("reads_a_merged_pull_request_with_its_comments", { timeout: TIMEOUT }, async () => {
    const tool = createGithubReadTool({ commentsPerPage: 5 });

    const { result } = await runTool(tool, { repository: "nodejs/node", number: 50000 });

    expect(result).toMatchObject({
      ok: true,
      kind: "pull_request",
      number: 50000,
      state: "closed",
      pull_request: { merged: true, base: "main" },
    });
    expect((result.comments as unknown[]).length).toBeGreaterThan(0);
  });

  it("searches_issues_of_one_repository", { timeout: TIMEOUT }, async () => {
    const tool = createGithubSearchTool();

    const { result } = await runTool(tool, {
      scope: "issues",
      query: "is:issue fs.watch",
      repository: "nodejs/node",
      per_page: 3,
    });

    expect(result).toMatchObject({ ok: true, scope: "issues" });
    expect(Number(result.total_count)).toBeGreaterThan(0);
    expect((result.items as Array<Record<string, unknown>>)[0]?.repository).toBe("nodejs/node");
  });

  it("refuses_a_missing_repository_as_not_found", { timeout: TIMEOUT }, async () => {
    const { result } = await runTool(createGithubReadTool(), {
      repository: "nodejs/this-repository-does-not-exist-0",
    });

    expect(result).toMatchObject({ ok: false, error: "not_found", status: 404 });
  });
});

describe.skipIf(!live || githubToken === "")(
  "live: GitHub REST with LOOPZERO_LIVE_GITHUB_TOKEN",
  () => {
    it("searches_code_in_one_repository", { timeout: TIMEOUT }, async () => {
      const tool = createGithubSearchTool({ token: githubToken });

      const { result, raw } = await runTool(tool, {
        scope: "code",
        query: "kMaxLength path:lib",
        repository: "nodejs/node",
        per_page: 2,
      });

      expect(raw).not.toContain(githubToken);
      expect(result).toMatchObject({ ok: true, scope: "code" });
      // GitHub may answer a code search with an empty, incomplete page while it indexes.
      if (result.incomplete_results !== true) expect(Number(result.total_count)).toBeGreaterThan(0);
    });
  },
);

describe.skipIf(!live)("live: Hugging Face Hub without a token", () => {
  it("searches_models_by_downloads", { timeout: TIMEOUT }, async () => {
    const { result } = await runTool(createHuggingfaceSearchTool(), {
      kind: "model",
      query: "bert-base-uncased",
      sort: "downloads",
      limit: 3,
    });

    expect(result).toMatchObject({ ok: true, kind: "model" });
    expect((result.items as Array<Record<string, unknown>>).map((item) => item.id)).toContain(
      "google-bert/bert-base-uncased",
    );
  });

  it("reads_a_model_with_its_card_following_the_rename_redirect", {
    timeout: TIMEOUT,
  }, async () => {
    const { result } = await runTool(createHuggingfaceReadTool({ maxCardChars: 500 }), {
      kind: "model",
      id: "gpt2",
    });

    expect(result).toMatchObject({
      ok: true,
      id: "openai-community/gpt2",
      pipeline_tag: "text-generation",
    });
    expect(typeof result.card).toBe("string");
    expect(String(result.card).length).toBeGreaterThan(0);
  });

  it("reads_a_paper", { timeout: TIMEOUT }, async () => {
    const { result } = await runTool(createHuggingfacePapersTool(), { arxiv_id: "1706.03762" });

    expect(result).toMatchObject({ ok: true, mode: "read", title: "Attention Is All You Need" });
  });

  it("lists_daily_papers", { timeout: TIMEOUT }, async () => {
    const { result } = await runTool(createHuggingfacePapersTool(), { limit: 2 });

    expect(result).toMatchObject({ ok: true, mode: "daily" });
    expect((result.items as unknown[]).length).toBeGreaterThan(0);
  });
});
