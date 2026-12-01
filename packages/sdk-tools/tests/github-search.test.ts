import { describe, expect, it } from "vitest";

import { createGithubTools } from "../src/github.js";
import { createGithubSearchTool } from "../src/github-search.js";
import { headersOf, jsonResponse, recording, routedFetch, runTool } from "./hub-recordings.js";

const API = "https://api.github.com";
const TOKEN = "ghp_test_token_never_echoed_0123456789";

function searchedQuery(url: string | undefined): URLSearchParams {
  return new URL(String(url)).searchParams;
}

describe("github_search", () => {
  it("refuses_code_search_without_a_token_before_any_request", async () => {
    const fake = routedFetch({});
    const tool = createGithubSearchTool({ fetchImpl: fake.fetchImpl });

    const { result } = await runTool(tool, { scope: "code", query: "kMaxLength" });

    expect(fake.calls).toHaveLength(0);
    expect(result).toMatchObject({ ok: false, error: "token_required", scope: "code" });
  });

  it("maps_recorded_code_results_with_their_matching_fragments", async () => {
    const fake = routedFetch({
      [`${API}/search/code`]: () => jsonResponse(recording("github-search-code")),
    });
    const tool = createGithubSearchTool({ fetchImpl: fake.fetchImpl, token: TOKEN });

    const { result } = await runTool(tool, {
      scope: "code",
      query: "kMaxLength path:lib",
      repository: "nodejs/node",
      per_page: 2,
    });

    expect(headersOf(fake.calls[0]).accept).toBe("application/vnd.github.text-match+json");
    expect(searchedQuery(fake.calls[0]?.url).get("q")).toBe("kMaxLength path:lib repo:nodejs/node");
    expect(result).toMatchObject({
      ok: true,
      scope: "code",
      total_count: 10,
      incomplete_results: false,
      page: 1,
      per_page: 2,
      next_page: 2,
    });
    const first = (result.items as Array<Record<string, unknown>>)[0];
    expect(first).toMatchObject({
      repository: "nodejs/node",
      path: "lib/stream/consumers.js",
      name: "consumers.js",
    });
    expect(first?.fragments).toEqual(
      expect.arrayContaining([expect.stringContaining("kMaxLength")]),
    );
  });

  it("maps_recorded_issue_results_and_sends_qualifiers_unchanged", async () => {
    const fake = routedFetch({
      [`${API}/search/issues`]: () => jsonResponse(recording("github-search-issues")),
    });
    const tool = createGithubSearchTool({ fetchImpl: fake.fetchImpl });

    const { result } = await runTool(tool, {
      scope: "issues",
      query: "is:issue fs.watch",
      repository: "nodejs/node",
      per_page: 2,
    });

    const params = searchedQuery(fake.calls[0]?.url);
    expect(params.get("q")).toBe("is:issue fs.watch repo:nodejs/node");
    expect(params.get("per_page")).toBe("2");
    expect(params.get("page")).toBe("1");
    expect(headersOf(fake.calls[0]).accept).toBe("application/vnd.github+json");
    expect(result).toMatchObject({ ok: true, total_count: 117, next_page: 2 });
    expect((result.items as Array<Record<string, unknown>>)[0]).toMatchObject({
      repository: "nodejs/node",
      number: 61398,
      kind: "issue",
      title: "`fs.watch`: endless file events reported",
      state: "open",
    });
  });

  it("maps_recorded_repository_results", async () => {
    const fake = routedFetch({
      [`${API}/search/repositories`]: () => jsonResponse(recording("github-search-repositories")),
    });

    const { result } = await runTool(createGithubSearchTool({ fetchImpl: fake.fetchImpl }), {
      scope: "repositories",
      query: "loopzero in:name",
      per_page: 2,
    });

    expect(result).toMatchObject({ ok: true, scope: "repositories", total_count: 14 });
    expect((result.items as Array<Record<string, unknown>>).map((item) => item.full_name)).toEqual([
      "arshinkazi/LoopZero",
      "MKss06/LoopZero",
    ]);
    expect((result.items as Array<Record<string, unknown>>)[1]).toMatchObject({
      language: "Python",
      stars: 0,
    });
  });

  it("stops_next_page_at_githubs_thousand_result_ceiling", async () => {
    const fake = routedFetch({
      [`${API}/search/issues`]: () =>
        jsonResponse({ total_count: 50_000, incomplete_results: false, items: [] }),
    });

    const { result } = await runTool(createGithubSearchTool({ fetchImpl: fake.fetchImpl }), {
      scope: "issues",
      query: "bug",
      page: 100,
      per_page: 10,
    });

    expect(result).toMatchObject({ ok: true, page: 100, next_page: null });
  });

  it("maps_the_recorded_422_to_validation_failed_with_githubs_message", async () => {
    const fake = routedFetch({
      [`${API}/search/issues`]: () => jsonResponse(recording("github-validation-failed"), 422),
    });

    const { result } = await runTool(createGithubSearchTool({ fetchImpl: fake.fetchImpl }), {
      scope: "issues",
      query: "x",
    });

    expect(result).toMatchObject({
      ok: false,
      error: "validation_failed",
      status: 422,
      message: "Validation Failed",
      scope: "issues",
    });
  });

  it("maps_the_recorded_401_of_anonymous_code_search_to_unauthorized", async () => {
    // Reached only when a token is configured but GitHub rejects it.
    const fake = routedFetch({
      [`${API}/search/code`]: () => jsonResponse(recording("github-requires-authentication"), 401),
    });

    const { result, raw } = await runTool(
      createGithubSearchTool({ fetchImpl: fake.fetchImpl, token: TOKEN }),
      { scope: "code", query: "x" },
    );

    expect(result).toMatchObject({
      ok: false,
      error: "unauthorized",
      status: 401,
      message: "Requires authentication",
    });
    expect(raw).not.toContain(TOKEN);
  });

  it("refuses_a_repository_that_is_not_owner_slash_repo", async () => {
    const fake = routedFetch({});

    const { result } = await runTool(createGithubSearchTool({ fetchImpl: fake.fetchImpl }), {
      scope: "issues",
      query: "x",
      repository: "a/b/c",
    });

    expect(fake.calls).toHaveLength(0);
    expect(result).toMatchObject({ ok: false, error: "invalid_arguments" });
  });
});

describe("createGithubTools", () => {
  it("builds_every_github_tool_sharing_one_token", async () => {
    const fake = routedFetch({
      [`${API}/search/code`]: () =>
        jsonResponse({ total_count: 0, incomplete_results: false, items: [] }),
    });

    const tools = createGithubTools({
      token: TOKEN,
      fetchImpl: fake.fetchImpl,
      read: { name: "gh_read" },
    });
    const search = tools.find((tool) => tool.name === "github_search");
    if (search === undefined) throw new Error("github_search missing");
    const { result } = await runTool(search, { scope: "code", query: "x" });

    expect(tools.map((tool) => tool.name)).toEqual([
      "gh_read",
      "github_search",
      "github_commits",
      "github_actions",
      "github_checks",
    ]);
    expect(result).toMatchObject({ ok: true, total_count: 0 });
    expect(headersOf(fake.calls[0]).authorization).toBe(`Bearer ${TOKEN}`);
  });
});
