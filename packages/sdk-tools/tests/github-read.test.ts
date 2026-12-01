import { describe, expect, it } from "vitest";

import { createGithubReadTool } from "../src/github-read.js";
import {
  headersOf,
  jsonResponse,
  recording,
  routedFetch,
  runTool,
  textResponse,
} from "./hub-recordings.js";

const API = "https://api.github.com";
const TOKEN = "ghp_test_token_never_echoed_0123456789";

describe("github_read — repository contents", () => {
  it("decodes_a_recorded_base64_file_into_text", async () => {
    const fake = routedFetch({
      [`${API}/repos/getloopscale/loopzero-sdk/contents/LICENSE`]: () =>
        jsonResponse(recording("github-file")),
    });
    const tool = createGithubReadTool({ fetchImpl: fake.fetchImpl });

    const { result } = await runTool(tool, {
      repository: "getloopscale/loopzero-sdk",
      path: "LICENSE",
    });

    expect(fake.calls.map((c) => c.url)).toEqual([
      `${API}/repos/getloopscale/loopzero-sdk/contents/LICENSE`,
    ]);
    expect(result).toMatchObject({
      ok: true,
      kind: "file",
      repository: "getloopscale/loopzero-sdk",
      path: "LICENSE",
      ref: null,
      sha: "4f6a0c643e0a687b069b401090839ba8ea51bb82",
      size: 11346,
      binary: false,
      truncated: false,
    });
    expect(String(result.content)).toContain("Apache License");
  });

  it("cuts_file_text_at_maxFileChars_and_flags_it", async () => {
    const fake = routedFetch({
      [`${API}/repos/o/r/contents/LICENSE`]: () => jsonResponse(recording("github-file")),
    });
    const tool = createGithubReadTool({ fetchImpl: fake.fetchImpl, maxFileChars: 100 });

    const { result } = await runTool(tool, { repository: "o/r", path: "LICENSE" });

    expect(Array.from(String(result.content))).toHaveLength(100);
    expect(result.truncated).toBe(true);
  });

  it("returns_a_binary_file_without_content", async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]).toString("base64");
    const fake = routedFetch({
      [`${API}/repos/o/r/contents/logo.png`]: () =>
        jsonResponse({ type: "file", encoding: "base64", content: png, size: 6, path: "logo.png" }),
    });

    const { result } = await runTool(createGithubReadTool({ fetchImpl: fake.fetchImpl }), {
      repository: "o/r",
      path: "logo.png",
    });

    expect(result).toMatchObject({ ok: true, kind: "file", binary: true, content: null });
  });

  it("refuses_a_file_over_one_megabyte_as_too_large", async () => {
    // Documented: between 1 and 100 MB the object answer has content "" and encoding "none".
    const fake = routedFetch({
      [`${API}/repos/o/r/contents/big.bin`]: () =>
        jsonResponse({
          type: "file",
          encoding: "none",
          content: "",
          size: 5_000_000,
          path: "big.bin",
        }),
    });

    const { result } = await runTool(createGithubReadTool({ fetchImpl: fake.fetchImpl }), {
      repository: "o/r",
      path: "big.bin",
    });

    expect(result).toMatchObject({
      ok: false,
      error: "too_large",
      size: 5_000_000,
      limit: 1_000_000,
    });
  });

  it("lists_a_recorded_directory_bounded_by_maxDirectoryEntries", async () => {
    const fake = routedFetch({
      [`${API}/repos/getloopscale/loopzero-sdk/contents/packages?ref=main`]: () =>
        jsonResponse(recording("github-directory")),
    });
    const tool = createGithubReadTool({ fetchImpl: fake.fetchImpl, maxDirectoryEntries: 2 });

    const { result } = await runTool(tool, {
      url: "https://github.com/getloopscale/loopzero-sdk/tree/main/packages",
    });

    expect(result).toEqual({
      ok: true,
      kind: "directory",
      repository: "getloopscale/loopzero-sdk",
      path: "packages",
      ref: "main",
      entries: [
        { name: "README.md", path: "packages/README.md", type: "file", size: 6313 },
        { name: "acp", path: "packages/acp", type: "dir", size: 0 },
      ],
      total_entries: 4,
      truncated: true,
    });
  });

  it("reads_a_blob_url_as_a_file_at_its_ref", async () => {
    const fake = routedFetch({
      [`${API}/repos/o/r/contents/docs/a%20b.md?ref=v1.2.0`]: () =>
        jsonResponse(recording("github-file")),
    });

    const { result } = await runTool(createGithubReadTool({ fetchImpl: fake.fetchImpl }), {
      url: "https://github.com/o/r/blob/v1.2.0/docs/a%20b.md",
    });

    expect(fake.calls[0]?.url).toBe(`${API}/repos/o/r/contents/docs/a%20b.md?ref=v1.2.0`);
    expect(result).toMatchObject({ ok: true, kind: "file", ref: "v1.2.0" });
  });

  it("reads_the_repository_root_when_no_path_is_given", async () => {
    const fake = routedFetch({ [`${API}/repos/o/r/contents`]: () => jsonResponse([]) });

    const { result } = await runTool(createGithubReadTool({ fetchImpl: fake.fetchImpl }), {
      url: "https://github.com/o/r",
    });

    expect(fake.calls[0]?.url).toBe(`${API}/repos/o/r/contents`);
    expect(result).toMatchObject({ ok: true, kind: "directory", path: "", entries: [] });
  });
});

describe("github_read — issues and pull requests", () => {
  it("reads_a_recorded_issue_with_one_page_of_comments", async () => {
    const fake = routedFetch({
      [`${API}/repos/getloopscale/loopzero/issues/13/comments`]: () =>
        jsonResponse(recording("github-issue-comments")),
      [`${API}/repos/getloopscale/loopzero/issues/13`]: () =>
        jsonResponse(recording("github-issue")),
    });
    const tool = createGithubReadTool({ fetchImpl: fake.fetchImpl, commentsPerPage: 2 });

    const { result } = await runTool(tool, {
      url: "https://github.com/getloopscale/loopzero/issues/13",
    });

    expect(fake.calls.map((c) => c.url)).toEqual([
      `${API}/repos/getloopscale/loopzero/issues/13`,
      `${API}/repos/getloopscale/loopzero/issues/13/comments?per_page=2&page=1`,
    ]);
    expect(result).toMatchObject({
      ok: true,
      kind: "issue",
      repository: "getloopscale/loopzero",
      number: 13,
      title: "LoopClaw: npm install fails with ERESOLVE on mixed OpenTelemetry versions",
      state: "open",
      labels: ["bug", "in-develop"],
      url: "https://github.com/getloopscale/loopzero/issues/13",
      body_truncated: false,
      comments_total: 3,
      comments_page: 1,
      comments_next_page: 2,
    });
    expect(result.comments).toHaveLength(2);
    expect((result.comments as Array<Record<string, unknown>>)[0]).toMatchObject({
      author: "paulohenriquevn",
      author_association: "MEMBER",
      body_truncated: false,
    });
    expect(result).not.toHaveProperty("pull_request");
  });

  it("cuts_issue_body_and_comments_at_their_bounds", async () => {
    const fake = routedFetch({
      [`${API}/repos/o/r/issues/13/comments`]: () =>
        jsonResponse(recording("github-issue-comments")),
      [`${API}/repos/o/r/issues/13`]: () => jsonResponse(recording("github-issue")),
    });
    const tool = createGithubReadTool({
      fetchImpl: fake.fetchImpl,
      maxBodyChars: 50,
      maxCommentChars: 10,
    });

    const { result } = await runTool(tool, { repository: "o/r", number: 13 });

    expect(Array.from(String(result.body))).toHaveLength(50);
    expect(result.body_truncated).toBe(true);
    const first = (result.comments as Array<Record<string, unknown>>)[0];
    expect(Array.from(String(first?.body))).toHaveLength(10);
    expect(first?.body_truncated).toBe(true);
  });

  it("makes_one_request_for_an_issue_without_comments", async () => {
    const fake = routedFetch({
      [`${API}/repos/o/r/issues/5`]: () =>
        jsonResponse({ number: 5, title: "t", state: "open", comments: 0, body: null }),
    });

    const { result } = await runTool(createGithubReadTool({ fetchImpl: fake.fetchImpl }), {
      repository: "o/r",
      number: 5,
    });

    expect(fake.calls).toHaveLength(1);
    expect(result).toMatchObject({
      ok: true,
      comments: [],
      comments_total: 0,
      comments_next_page: null,
      body: "",
    });
  });

  it("reads_a_recorded_pull_request_with_merge_state_and_skips_empty_review_comments", async () => {
    const fake = routedFetch({
      [`${API}/repos/nodejs/node/issues/50000/comments`]: () =>
        jsonResponse(recording("github-issue-comments")),
      [`${API}/repos/nodejs/node/issues/50000`]: () =>
        jsonResponse(recording("github-pull-as-issue")),
      [`${API}/repos/nodejs/node/pulls/50000`]: () => jsonResponse(recording("github-pull")),
    });

    const { result } = await runTool(createGithubReadTool({ fetchImpl: fake.fetchImpl }), {
      url: "https://github.com/nodejs/node/pull/50000",
    });

    expect(fake.calls.map((c) => c.url)).toEqual([
      `${API}/repos/nodejs/node/issues/50000`,
      `${API}/repos/nodejs/node/issues/50000/comments?per_page=30&page=1`,
      `${API}/repos/nodejs/node/pulls/50000`,
    ]);
    expect(result).toMatchObject({
      ok: true,
      kind: "pull_request",
      title: "meta: bump actions/upload-artifact from 3.1.2 to 3.1.3",
      state: "closed",
      author: "dependabot[bot]",
      pull_request: {
        merged: true,
        merged_at: "2023-10-04T19:15:11Z",
        draft: false,
        head: "dependabot/github_actions/actions/upload-artifact-3.1.3",
        base: "main",
        additions: 4,
        deletions: 4,
        changed_files: 4,
        commits: 1,
        review_comments_total: 0,
        review_comments: [],
        review_comments_next_page: null,
      },
    });
  });

  it("reads_review_comments_of_a_pull_request_that_has_them", async () => {
    const review = {
      id: 1,
      path: "lib/fs.js",
      line: 12,
      body: "Use a constant here",
      user: { login: "reviewer" },
      created_at: "2026-11-01T00:00:00Z",
      html_url: "https://github.com/o/r/pull/7#discussion_r1",
      diff_hunk: "@@ -1 +1 @@",
    };
    const fake = routedFetch({
      [`${API}/repos/o/r/issues/7`]: () =>
        jsonResponse({ number: 7, title: "t", state: "open", comments: 0, pull_request: {} }),
      [`${API}/repos/o/r/pulls/7/comments`]: () => jsonResponse([review]),
      [`${API}/repos/o/r/pulls/7`]: () =>
        jsonResponse({
          merged: false,
          review_comments: 1,
          head: { ref: "f" },
          base: { ref: "main" },
        }),
    });

    const { result } = await runTool(createGithubReadTool({ fetchImpl: fake.fetchImpl }), {
      repository: "o/r",
      number: 7,
    });

    expect(fake.calls.at(-1)?.url).toBe(`${API}/repos/o/r/pulls/7/comments?per_page=30&page=1`);
    expect((result.pull_request as Record<string, unknown>).review_comments).toEqual([
      {
        author: "reviewer",
        author_association: null,
        created_at: "2026-11-01T00:00:00Z",
        url: "https://github.com/o/r/pull/7#discussion_r1",
        body: "Use a constant here",
        body_truncated: false,
        path: "lib/fs.js",
        line: 12,
      },
    ]);
  });

  it("skips_the_comment_request_for_a_page_past_the_last_comment", async () => {
    const fake = routedFetch({
      [`${API}/repos/o/r/issues/13`]: () => jsonResponse(recording("github-issue")),
    });

    const { result } = await runTool(createGithubReadTool({ fetchImpl: fake.fetchImpl }), {
      repository: "o/r",
      number: 13,
      comments_page: 2,
    });

    expect(fake.calls).toHaveLength(1);
    expect(result).toMatchObject({
      ok: true,
      comments: [],
      comments_page: 2,
      comments_next_page: null,
    });
  });
});

describe("github_read — refused input makes no request", () => {
  const cases: Array<[string, Record<string, unknown>, string]> = [
    [
      "url_with_repository",
      { url: "https://github.com/o/r", repository: "o/r" },
      "invalid_arguments",
    ],
    ["no_url_and_no_repository", { path: "README.md" }, "invalid_arguments"],
    ["repository_without_slash", { repository: "just-a-name" }, "invalid_arguments"],
    ["path_with_dot_dot", { repository: "o/r", path: "docs/../../etc" }, "invalid_arguments"],
    ["number_with_path", { repository: "o/r", number: 3, path: "a" }, "invalid_arguments"],
    ["ref_with_colon", { repository: "o/r", ref: "main:secret" }, "invalid_arguments"],
    ["url_on_another_host", { url: "https://gitlab.com/o/r/issues/1" }, "unsupported_url"],
    ["url_with_credentials", { url: "https://user:pw@github.com/o/r" }, "unsupported_url"],
    ["url_to_a_wiki_page", { url: "https://github.com/o/r/wiki/Home" }, "unsupported_url"],
    [
      "url_with_a_non_numeric_issue",
      { url: "https://github.com/o/r/issues/new" },
      "unsupported_url",
    ],
  ];
  for (const [name, input, error] of cases) {
    it(`refuses_${name}`, async () => {
      const fake = routedFetch({});

      const { result } = await runTool(createGithubReadTool({ fetchImpl: fake.fetchImpl }), input);

      expect(fake.calls).toHaveLength(0);
      expect(result).toMatchObject({ ok: false, error });
    });
  }
});

describe("github_read — upstream failures are typed", () => {
  async function failWith(response: () => Response, now?: () => number) {
    const fake = routedFetch({ [`${API}/repos/o/r/contents`]: response });
    const tool = createGithubReadTool({
      fetchImpl: fake.fetchImpl,
      token: TOKEN,
      ...(now ? { now } : {}),
    });
    return runTool(tool, { repository: "o/r" });
  }

  it("maps_the_recorded_404_to_not_found_with_githubs_message", async () => {
    const { result } = await failWith(() => jsonResponse(recording("github-not-found"), 404));
    expect(result).toEqual({
      ok: false,
      error: "not_found",
      repository: "o/r",
      status: 404,
      message: "Not Found",
    });
  });

  it("maps_401_to_unauthorized", async () => {
    const { result } = await failWith(() => jsonResponse({ message: "Bad credentials" }, 401));
    expect(result).toMatchObject({
      ok: false,
      error: "unauthorized",
      status: 401,
      message: "Bad credentials",
    });
  });

  it("maps_a_403_without_quota_headers_to_forbidden", async () => {
    const { result } = await failWith(() =>
      jsonResponse({ message: "Resource not accessible" }, 403, {
        "x-ratelimit-remaining": "4999",
      }),
    );
    expect(result).toMatchObject({ ok: false, error: "forbidden", status: 403 });
  });

  it("maps_410_to_gone", async () => {
    const { result } = await failWith(() =>
      jsonResponse({ message: "This issue was deleted" }, 410),
    );
    expect(result).toMatchObject({ ok: false, error: "gone", status: 410 });
  });

  it("maps_an_exhausted_primary_limit_to_rate_limited_with_the_reset_time", async () => {
    const reset = 1_796_126_799;
    const { result } = await failWith(
      () =>
        jsonResponse({ message: "API rate limit exceeded" }, 403, {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(reset),
          "x-ratelimit-resource": "core",
        }),
      () => (reset - 120) * 1000,
    );
    expect(result).toEqual({
      ok: false,
      error: "rate_limited",
      repository: "o/r",
      status: 403,
      resource: "core",
      reset_at: new Date(reset * 1000).toISOString(),
      retry_after_seconds: 120,
    });
  });

  it("maps_a_secondary_limit_429_with_retry_after_to_rate_limited", async () => {
    const now = Date.UTC(2026, 11, 1, 12, 0, 0);
    const { result } = await failWith(
      () => jsonResponse({ message: "secondary rate limit" }, 429, { "retry-after": "60" }),
      () => now,
    );
    expect(result).toMatchObject({
      ok: false,
      error: "rate_limited",
      status: 429,
      retry_after_seconds: 60,
      reset_at: new Date(now + 60_000).toISOString(),
    });
  });

  it("maps_a_500_to_upstream_error", async () => {
    const { result } = await failWith(() => textResponse("boom", 500));
    expect(result).toMatchObject({ ok: false, error: "upstream_error", status: 500 });
  });

  it("maps_a_body_that_is_not_json_to_invalid_response", async () => {
    const { result } = await failWith(() => textResponse("<html>", 200));
    expect(result).toMatchObject({ ok: false, error: "invalid_response" });
  });

  it("refuses_a_body_over_maxResponseBytes_as_too_large", async () => {
    const fake = routedFetch({
      [`${API}/repos/o/r/contents`]: () => textResponse("x".repeat(2048)),
    });
    const tool = createGithubReadTool({ fetchImpl: fake.fetchImpl, maxResponseBytes: 1024 });
    const { result } = await runTool(tool, { repository: "o/r" });
    expect(result).toMatchObject({ ok: false, error: "too_large", limit: 1024 });
  });

  it("maps_a_network_error_to_fetch_failed_with_only_its_name", async () => {
    const { result, raw } = await failWith(() => {
      throw new TypeError(`connect failed while sending ${TOKEN}`);
    });
    expect(result).toEqual({
      ok: false,
      error: "fetch_failed",
      repository: "o/r",
      error_name: "TypeError",
    });
    expect(raw).not.toContain(TOKEN);
  });
});

describe("github_read — transport", () => {
  function hangingFetch() {
    const fetchImpl = (_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        );
      });
    return fetchImpl as typeof fetch;
  }

  it("reports_timeout_when_github_does_not_answer_in_time", async () => {
    const tool = createGithubReadTool({ fetchImpl: hangingFetch(), timeoutMs: 20 });
    const { result } = await runTool(tool, { repository: "o/r" });
    expect(result).toEqual({ ok: false, error: "timeout", repository: "o/r", timeout_ms: 20 });
  });

  it("reports_aborted_when_the_run_is_cancelled", async () => {
    const controller = new AbortController();
    const tool = createGithubReadTool({ fetchImpl: hangingFetch(), timeoutMs: 60_000 });
    const pending = runTool(tool, { repository: "o/r" }, controller.signal);
    controller.abort();
    const { result } = await pending;
    expect(result).toEqual({ ok: false, error: "aborted", repository: "o/r" });
  });

  it("follows_a_same_origin_redirect_for_a_renamed_repository_with_the_token", async () => {
    const moved = `${API}/repositories/123/contents`;
    const fake = routedFetch({
      [`${API}/repos/old/name/contents`]: () =>
        new Response(null, { status: 301, headers: { location: moved } }),
      [moved]: () => jsonResponse([]),
    });
    const tool = createGithubReadTool({ fetchImpl: fake.fetchImpl, token: TOKEN });

    const { result } = await runTool(tool, { repository: "old/name" });

    expect(fake.calls.map((c) => c.url)).toEqual([`${API}/repos/old/name/contents`, moved]);
    expect(headersOf(fake.calls[1]).authorization).toBe(`Bearer ${TOKEN}`);
    expect(result).toMatchObject({ ok: true, kind: "directory" });
  });

  it("refuses_a_redirect_to_another_origin_without_following_it", async () => {
    const fake = routedFetch({
      [`${API}/repos/o/r/contents`]: () =>
        new Response(null, { status: 302, headers: { location: "https://evil.example/steal" } }),
    });
    const tool = createGithubReadTool({ fetchImpl: fake.fetchImpl, token: TOKEN });

    const { result, raw } = await runTool(tool, { repository: "o/r" });

    expect(fake.calls).toHaveLength(1);
    expect(result).toMatchObject({ ok: false, error: "redirect_blocked", status: 302 });
    expect(raw).not.toContain(TOKEN);
  });

  it("refuses_a_redirect_loop_after_three_hops", async () => {
    const fake = routedFetch({
      [`${API}/repos/o/r/contents`]: () =>
        new Response(null, { status: 301, headers: { location: `${API}/repos/o/r/contents` } }),
    });
    const { result } = await runTool(createGithubReadTool({ fetchImpl: fake.fetchImpl }), {
      repository: "o/r",
    });
    expect(fake.calls).toHaveLength(4);
    expect(result).toMatchObject({
      ok: false,
      error: "redirect_blocked",
      reason: "too many redirects",
    });
  });

  it("sends_the_documented_headers_and_no_authorization_without_a_token", async () => {
    const fake = routedFetch({ [`${API}/repos/o/r/contents`]: () => jsonResponse([]) });
    await runTool(createGithubReadTool({ fetchImpl: fake.fetchImpl }), { repository: "o/r" });
    expect(headersOf(fake.calls[0])).toEqual({
      accept: "application/vnd.github+json",
      "user-agent": "loopzero-sdk-tools",
      "x-github-api-version": "2022-11-28",
    });
    expect(fake.calls[0]?.init?.redirect).toBe("manual");
  });
});

describe("createGithubReadTool — construction", () => {
  it("throws_RangeError_for_a_blank_token", () => {
    expect(() => createGithubReadTool({ token: "  " })).toThrow(RangeError);
  });

  it("throws_RangeError_for_a_token_with_a_newline", () => {
    expect(() => createGithubReadTool({ token: "abc\ndef" })).toThrow(/control characters/);
  });

  it("throws_RangeError_for_a_fractional_timeout", () => {
    expect(() => createGithubReadTool({ timeoutMs: 1.5 })).toThrow(
      /timeoutMs must be a positive integer/,
    );
  });

  it("throws_RangeError_for_commentsPerPage_over_100", () => {
    expect(() => createGithubReadTool({ commentsPerPage: 101 })).toThrow(/at most 100/);
  });

  it("states_its_configured_bounds_in_the_description", () => {
    const tool = createGithubReadTool({ maxFileChars: 1234, commentsPerPage: 7 });
    expect(tool.name).toBe("github_read");
    expect(tool.description).toContain("1234 characters");
    expect(tool.description).toContain("up to 7 comments");
  });
});
