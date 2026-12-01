import { describe, expect, it } from "vitest";

import { createGithubActionsTool } from "../src/github-actions.js";
import { createGithubChecksTool } from "../src/github-checks.js";
import { createGithubCommitsTool } from "../src/github-commits.js";
import { ciRecording, recordedLogTail } from "./github-ci-recordings.js";
import { headersOf, jsonResponse, routedFetch, runTool, textResponse } from "./hub-recordings.js";

const API = "https://api.github.com";
const TOKEN = "ghp_test_token_never_echoed_0123456789";
const COMMIT = "e8584ca22e2a24a688ff227e96026dd25da66713";
const JOB = 142615621761;
const RUN = 46639787490;
const NODE = `${API}/repos/nodejs/node`;
const STORAGE =
  "https://productionresultssa2.blob.core.windows.net/actions-results/x/logs/job/job-logs.txt?sig=signed-secret";
const PR_HEAD = "5e61a8c5b0aadc66afc69ede3a9fa9b9150fe21e";

function noRequests(): typeof fetch {
  return (async (url: string | URL | Request) => {
    throw new Error(`unexpected request to ${String(url)}`);
  }) as typeof fetch;
}

describe("github_commits — reading one commit", () => {
  it("summarizes_the_recorded_commit_files_without_patches_by_default", async () => {
    const fake = routedFetch({
      [`${API}/repos/getloopscale/loopzero/commits/${COMMIT}`]: () =>
        jsonResponse(ciRecording("commit")),
    });
    const tool = createGithubCommitsTool({ fetchImpl: fake.fetchImpl });

    const { result } = await runTool(tool, { repository: "getloopscale/loopzero", commit: COMMIT });

    expect(result).toMatchObject({
      ok: true,
      mode: "read",
      sha: COMMIT,
      parents: ["0775842103948ada612eb256ea66a234f8961846"],
      stats: { additions: 73, deletions: 1, total: 74 },
      files_total: 1,
      files_truncated: false,
      files_may_be_incomplete: false,
      author: { name: "paulohenriquevn", login: "paulohenriquevn" },
    });
    expect(result.files).toEqual([
      {
        filename: "tests/lint/no-ptbr.test.ts",
        previous_filename: null,
        status: "modified",
        additions: 73,
        deletions: 1,
        changes: 74,
      },
    ]);
  });

  it("returns_each_patch_cut_at_maxPatchChars_when_include_patch_is_set", async () => {
    const fake = routedFetch({
      [`${API}/repos/o/r/commits/${COMMIT}`]: () => jsonResponse(ciRecording("commit")),
    });
    const tool = createGithubCommitsTool({ fetchImpl: fake.fetchImpl, maxPatchChars: 50 });

    const { result } = await runTool(tool, {
      url: `https://github.com/o/r/commit/${COMMIT}`,
      include_patch: true,
    });

    const [file] = result.files as Array<Record<string, unknown>>;
    expect(Array.from(String(file?.patch))).toHaveLength(50);
    expect(file?.patch_truncated).toBe(true);
  });

  it("maps_the_recorded_422_for_an_unknown_commit_to_validation_failed", async () => {
    const fake = routedFetch({
      [`${API}/repos/o/r/commits/missing-branch`]: () =>
        jsonResponse(ciRecording("commit-missing"), 422),
    });

    const { result } = await runTool(createGithubCommitsTool({ fetchImpl: fake.fetchImpl }), {
      repository: "o/r",
      commit: "missing-branch",
    });

    expect(result).toMatchObject({
      ok: false,
      error: "validation_failed",
      status: 422,
      message: "No commit found for SHA: does-not-exist-branch",
    });
  });

  it("refuses_list_filters_next_to_commit_without_a_request", async () => {
    const tool = createGithubCommitsTool({ fetchImpl: noRequests() });

    const { result } = await runTool(tool, { repository: "o/r", commit: COMMIT, path: "src" });

    expect(result).toMatchObject({ ok: false, error: "invalid_arguments" });
    expect(String(result.reason)).toContain("path");
  });

  it("refuses_a_url_that_is_not_a_commit_url", async () => {
    const tool = createGithubCommitsTool({ fetchImpl: noRequests() });

    const { result } = await runTool(tool, { url: "https://github.com/o/r/pull/1" });

    expect(result).toMatchObject({ ok: false, error: "unsupported_url" });
  });
});

describe("github_commits — listing history", () => {
  it("lists_recorded_commits_with_their_titles_and_the_next_page_from_the_link_header", async () => {
    const fake = routedFetch({
      [`${API}/repos/getloopscale/loopzero/commits?`]: () =>
        jsonResponse(ciRecording("commits-list"), 200, {
          link: '<https://api.github.com/repositories/1/commits?sha=workspace&per_page=2&page=2>; rel="next"',
        }),
    });
    const tool = createGithubCommitsTool({ fetchImpl: fake.fetchImpl });

    const { result } = await runTool(tool, {
      repository: "getloopscale/loopzero",
      ref: "workspace",
      path: "apps/loopclaw",
      since: "2026-11-01T00:00:00Z",
      per_page: 2,
    });

    const url = new URL(String(fake.calls[0]?.url));
    expect(Object.fromEntries(url.searchParams)).toEqual({
      sha: "workspace",
      path: "apps/loopclaw",
      since: "2026-11-01T00:00:00Z",
      per_page: "2",
      page: "1",
    });
    expect(result).toMatchObject({ ok: true, mode: "list", next_page: 2, per_page: 2 });
    expect((result.items as Array<Record<string, unknown>>)[0]).toMatchObject({
      sha: "d0a577d9c552087475251a172ae782c67e305b4a",
      title:
        "feat(host,agents,loopclaw): portals, a synthetic QA channel, guidance and skill libraries",
    });
  });

  it("reports_no_next_page_when_the_link_header_has_none", async () => {
    const fake = routedFetch({
      [`${API}/repos/o/r/commits?`]: () => jsonResponse(ciRecording("commits-list")),
    });

    const { result } = await runTool(createGithubCommitsTool({ fetchImpl: fake.fetchImpl }), {
      repository: "o/r",
    });

    expect(result.next_page).toBeNull();
  });

  it("refuses_a_since_that_is_not_an_iso_date_without_a_request", async () => {
    const tool = createGithubCommitsTool({ fetchImpl: noRequests() });

    const { result } = await runTool(tool, { repository: "o/r", since: "last tuesday" });

    expect(result).toMatchObject({
      ok: false,
      error: "invalid_arguments",
      reason: "since must be an ISO 8601 date",
    });
  });
});

describe("github_actions — runs and jobs", () => {
  it("lists_recorded_failed_runs_with_the_filters_in_the_query", async () => {
    const fake = routedFetch({
      [`${NODE}/actions/runs?`]: () => jsonResponse(ciRecording("runs-failure")),
    });
    const tool = createGithubActionsTool({ fetchImpl: fake.fetchImpl });

    const { result } = await runTool(tool, {
      repository: "nodejs/node",
      status: "failure",
      branch: "main",
      per_page: 3,
    });

    const url = new URL(String(fake.calls[0]?.url));
    expect(Object.fromEntries(url.searchParams)).toEqual({
      branch: "main",
      status: "failure",
      per_page: "3",
      page: "1",
    });
    expect(result).toMatchObject({ ok: true, mode: "runs", total_count: 2500, next_page: 2 });
    expect((result.items as Array<Record<string, unknown>>)[2]).toMatchObject({
      id: RUN,
      name: "Test Linux",
      event: "pull_request",
      conclusion: "failure",
      head_sha: "c7c5799c76c5c782be6c996ac08090b96327cf7b",
    });
  });

  it("returns_an_empty_run_list_for_a_repository_without_actions", async () => {
    const fake = routedFetch({
      [`${API}/repos/getloopscale/loopzero/actions/runs?`]: () =>
        jsonResponse(ciRecording("runs-empty")),
    });

    const { result } = await runTool(createGithubActionsTool({ fetchImpl: fake.fetchImpl }), {
      repository: "getloopscale/loopzero",
    });

    expect(result).toMatchObject({ ok: true, total_count: 0, items: [], next_page: null });
  });

  it("lists_the_jobs_of_a_run_url_with_their_failed_steps", async () => {
    const fake = routedFetch({
      [`${NODE}/actions/runs/${RUN}/jobs?`]: () => jsonResponse(ciRecording("jobs")),
    });

    const { result } = await runTool(createGithubActionsTool({ fetchImpl: fake.fetchImpl }), {
      url: `https://github.com/nodejs/node/actions/runs/${RUN}`,
    });

    expect(fake.calls[0]?.url).toBe(
      `${NODE}/actions/runs/${RUN}/jobs?filter=latest&per_page=10&page=1`,
    );
    expect(result).toMatchObject({ ok: true, mode: "jobs", run_id: RUN, total_count: 2 });
    expect((result.items as Array<Record<string, unknown>>)[0]).toMatchObject({
      id: JOB,
      name: "test-linux (ubuntu-24.04)",
      conclusion: "failure",
      failed_steps: [{ number: expect.any(Number), name: "Test" }],
    });
  });

  it("refuses_run_filters_next_to_a_job_id_without_a_request", async () => {
    const tool = createGithubActionsTool({ fetchImpl: noRequests() });

    const { result } = await runTool(tool, { repository: "o/r", job_id: 1, status: "failure" });

    expect(result).toMatchObject({ ok: false, error: "invalid_arguments" });
  });

  it("refuses_a_short_head_sha_filter_without_a_request", async () => {
    const tool = createGithubActionsTool({ fetchImpl: noRequests() });

    const { result } = await runTool(tool, { repository: "o/r", head_sha: "abc1234" });

    expect(result).toMatchObject({ ok: false, error: "invalid_arguments" });
  });
});

function logRoutes(overrides: Record<string, () => Response> = {}) {
  const tail = recordedLogTail();
  const total = 18_594_593;
  return routedFetch({
    [`${NODE}/actions/jobs/${JOB}/logs`]: () =>
      new Response(null, { status: 302, headers: { location: STORAGE } }),
    [`${NODE}/actions/jobs/${JOB}`]: () => jsonResponse(ciRecording("job")),
    [STORAGE]: storageFake(total, total - Buffer.byteLength(tail), tail),
    ...overrides,
  });
}

/** The storage's documented behaviour: HEAD gives the size, an explicit range gives 206. */
function storageFake(total: number, start: number, tail: string) {
  let call = 0;
  return () => {
    call += 1;
    if (call === 1)
      return new Response(null, { status: 200, headers: { "content-length": `${total}` } });
    return textResponse(tail, 206, {
      "content-range": `bytes ${start}-${total - 1}/${total}`,
      "content-length": `${Buffer.byteLength(tail)}`,
    });
  };
}

describe("github_actions — job logs", () => {
  it("reads_the_recorded_tail_of_a_completed_job_as_whole_lines", async () => {
    const fake = logRoutes();
    const tool = createGithubActionsTool({
      token: TOKEN,
      fetchImpl: fake.fetchImpl,
      maxLogBytes: Buffer.byteLength(recordedLogTail()),
    });

    const { result } = await runTool(tool, {
      url: `https://github.com/nodejs/node/actions/runs/${RUN}/job/${JOB}`,
    });

    expect(result).toMatchObject({
      ok: true,
      mode: "job_log",
      run_id: RUN,
      job_id: JOB,
      conclusion: "failure",
      failed_steps: [{ name: "Test" }],
      log_bytes_total: 18_594_593,
      log_tail_partial: true,
      error_lines: [],
    });
    expect(
      String(result.log_tail).startsWith("2026-12-01T12:34:07.2420662Z Cache hits (Assembler)"),
    ).toBe(true);
  });

  it("asks_the_storage_for_an_explicit_byte_range_without_the_github_token", async () => {
    const fake = logRoutes();
    const tool = createGithubActionsTool({
      token: TOKEN,
      fetchImpl: fake.fetchImpl,
      maxLogBytes: 1000,
    });

    const { raw } = await runTool(tool, { repository: "nodejs/node", job_id: JOB });

    const storageCalls = fake.calls.filter((call) => call.url === STORAGE);
    expect(storageCalls.map((call) => call.init?.method)).toEqual(["HEAD", "GET"]);
    expect(headersOf(storageCalls[1])).toMatchObject({ range: "bytes=18593593-18594592" });
    for (const call of storageCalls) {
      expect(headersOf(call).authorization).toBeUndefined();
      expect(call.init?.credentials).toBe("omit");
    }
    expect(headersOf(fake.calls[0]).authorization).toBe(`Bearer ${TOKEN}`);
    expect(raw).not.toContain("signed-secret");
  });

  it("refuses_a_partial_answer_that_does_not_match_the_requested_range", async () => {
    const fake = logRoutes({
      [STORAGE]: (() => {
        let call = 0;
        return () => {
          call += 1;
          return call === 1
            ? new Response(null, { status: 200, headers: { "content-length": "5000" } })
            : textResponse("whole body", 200);
        };
      })(),
    });

    const { result } = await runTool(
      createGithubActionsTool({ token: TOKEN, fetchImpl: fake.fetchImpl, maxLogBytes: 100 }),
      { repository: "nodejs/node", job_id: JOB },
    );

    expect(result).toMatchObject({ ok: false, error: "log_unavailable", status: 200 });
  });

  it("collects_the_error_lines_found_in_the_tail", async () => {
    const tail =
      "2026-12-01T00:00:00Z ok\n2026-12-01T00:00:01Z ##[error]Process completed with exit code 2.\n";
    const fake = logRoutes({ [STORAGE]: storageFake(Buffer.byteLength(tail), 0, tail) });

    const { result } = await runTool(
      createGithubActionsTool({ token: TOKEN, fetchImpl: fake.fetchImpl }),
      { repository: "nodejs/node", job_id: JOB },
    );

    expect(result).toMatchObject({
      ok: true,
      log_tail_partial: false,
      log_tail: tail,
      error_lines: ["2026-12-01T00:00:01Z ##[error]Process completed with exit code 2."],
    });
  });

  it("maps_the_recorded_anonymous_403_to_forbidden_with_a_token_hint", async () => {
    const fake = logRoutes({
      [`${NODE}/actions/jobs/${JOB}/logs`]: () =>
        jsonResponse(ciRecording("job-logs-anonymous"), 403),
    });

    const { result } = await runTool(createGithubActionsTool({ fetchImpl: fake.fetchImpl }), {
      repository: "nodejs/node",
      job_id: JOB,
    });

    expect(result).toMatchObject({
      ok: false,
      error: "forbidden",
      status: 403,
      message: "Must have admin rights to Repository.",
    });
    expect(String(result.hint)).toContain("pass a token");
  });

  it("refuses_a_job_that_has_not_completed_before_asking_for_its_log", async () => {
    const running = { ...(ciRecording("job") as Record<string, unknown>), status: "in_progress" };
    const fake = routedFetch({ [`${NODE}/actions/jobs/${JOB}`]: () => jsonResponse(running) });

    const { result } = await runTool(
      createGithubActionsTool({ token: TOKEN, fetchImpl: fake.fetchImpl }),
      { repository: "nodejs/node", job_id: JOB },
    );

    expect(result).toMatchObject({
      ok: false,
      error: "job_in_progress",
      job_status: "in_progress",
    });
    expect(fake.calls).toHaveLength(1);
  });

  it("refuses_a_log_redirect_outside_github_storage_without_following_it", async () => {
    const fake = logRoutes({
      [`${NODE}/actions/jobs/${JOB}/logs`]: () =>
        new Response(null, { status: 302, headers: { location: "https://evil.example/log.txt" } }),
    });

    const { result } = await runTool(
      createGithubActionsTool({ token: TOKEN, fetchImpl: fake.fetchImpl }),
      { repository: "nodejs/node", job_id: JOB },
    );

    expect(result).toMatchObject({ ok: false, error: "log_unavailable" });
    expect(fake.calls.some((call) => call.url.startsWith("https://evil.example"))).toBe(false);
  });

  it("maps_an_expired_log_410_to_gone", async () => {
    const fake = logRoutes({
      [`${NODE}/actions/jobs/${JOB}/logs`]: () => jsonResponse({ message: "Gone" }, 410),
    });

    const { result } = await runTool(
      createGithubActionsTool({ token: TOKEN, fetchImpl: fake.fetchImpl }),
      { repository: "nodejs/node", job_id: JOB },
    );

    expect(result).toMatchObject({ ok: false, error: "gone", status: 410 });
  });

  it("never_echoes_a_storage_transport_error_message_that_quotes_the_signed_url", async () => {
    const fake = logRoutes({
      [STORAGE]: () => {
        throw new TypeError(`fetch failed for ${STORAGE}`);
      },
    });

    const { raw, result } = await runTool(
      createGithubActionsTool({ token: TOKEN, fetchImpl: fake.fetchImpl }),
      { repository: "nodejs/node", job_id: JOB },
    );

    expect(result).toMatchObject({ ok: false, error: "log_unavailable", error_name: "TypeError" });
    expect(raw).not.toContain("signed-secret");
  });
});

describe("github_checks", () => {
  function checkRoutes(runs: unknown, status: unknown) {
    return routedFetch({
      [`${NODE}/pulls/66792`]: () => jsonResponse(ciRecording("pull")),
      [`${NODE}/commits/${PR_HEAD}/check-runs?`]: () => jsonResponse(runs),
      [`${NODE}/commits/${PR_HEAD}/status?`]: () => jsonResponse(status),
    });
  }

  it("reads_the_recorded_checks_of_a_pull_request_head", async () => {
    const fake = checkRoutes(ciRecording("check-runs"), ciRecording("combined-status-empty"));

    const { result } = await runTool(createGithubChecksTool({ fetchImpl: fake.fetchImpl }), {
      url: "https://github.com/nodejs/node/pull/66792",
    });

    expect(fake.calls.map((call) => call.url)).toEqual([
      `${NODE}/pulls/66792`,
      `${NODE}/commits/${PR_HEAD}/check-runs?filter=latest&per_page=100`,
      `${NODE}/commits/${PR_HEAD}/status?per_page=100`,
    ]);
    expect(result).toMatchObject({
      ok: true,
      number: 66792,
      head_sha: PR_HEAD,
      state: "success",
      counts: { success: 4, neutral: 8, failure: 0, pending: 0, unknown: 0 },
      total: 12,
      truncated: false,
    });
    expect((result.checks as Array<Record<string, unknown>>)[0]).toMatchObject({
      source: "check_run",
      name: "Apply contributor guidance",
      state: "success",
    });
  });

  it("does_not_read_an_empty_combined_status_as_pending_work", async () => {
    const fake = checkRoutes(
      { total_count: 0, check_runs: [] },
      ciRecording("combined-status-empty"),
    );

    const { result } = await runTool(createGithubChecksTool({ fetchImpl: fake.fetchImpl }), {
      repository: "nodejs/node",
      number: 66792,
    });

    expect(result).toMatchObject({ ok: true, state: "none", checks: [] });
  });

  it("puts_a_failed_status_first_and_reports_failure", async () => {
    const status = {
      ...(ciRecording("combined-status-empty") as Record<string, unknown>),
      state: "failure",
      total_count: 1,
      statuses: [{ context: "ci/jenkins", state: "error", target_url: "https://ci.example/1" }],
    };
    const fake = checkRoutes(ciRecording("check-runs"), status);

    const { result } = await runTool(createGithubChecksTool({ fetchImpl: fake.fetchImpl }), {
      repository: "nodejs/node",
      number: 66792,
    });

    expect(result.state).toBe("failure");
    expect((result.checks as Array<Record<string, unknown>>)[0]).toMatchObject({
      source: "status",
      name: "ci/jenkins",
      state: "failure",
      url: "https://ci.example/1",
    });
  });

  it("reports_pending_while_a_check_run_is_in_progress", async () => {
    const runs = ciRecording("check-runs") as { total_count: number; check_runs: unknown[] };
    const inProgress = {
      ...(runs.check_runs[0] as object),
      status: "in_progress",
      conclusion: null,
    };
    const fake = checkRoutes(
      { total_count: runs.total_count, check_runs: [inProgress, ...runs.check_runs.slice(1)] },
      ciRecording("combined-status-empty"),
    );

    const { result } = await runTool(createGithubChecksTool({ fetchImpl: fake.fetchImpl }), {
      repository: "nodejs/node",
      number: 66792,
    });

    expect(result).toMatchObject({ state: "pending", counts: { pending: 1 } });
  });

  it("reports_incomplete_when_github_holds_more_checks_than_one_page", async () => {
    const runs = ciRecording("check-runs") as { check_runs: unknown[] };
    const fake = checkRoutes(
      { total_count: 150, check_runs: runs.check_runs },
      ciRecording("combined-status-empty"),
    );

    const { result } = await runTool(createGithubChecksTool({ fetchImpl: fake.fetchImpl }), {
      repository: "nodejs/node",
      number: 66792,
    });

    expect(result).toMatchObject({ state: "incomplete", truncated: true, total: 150 });
  });

  it("reads_checks_of_a_commit_url_without_a_pull_request_request", async () => {
    const fake = checkRoutes(ciRecording("check-runs"), ciRecording("combined-status-empty"));

    const { result } = await runTool(createGithubChecksTool({ fetchImpl: fake.fetchImpl }), {
      url: `https://github.com/nodejs/node/commit/${PR_HEAD}`,
    });

    expect(fake.calls).toHaveLength(2);
    expect(result).toMatchObject({ ok: true, number: null, ref: PR_HEAD, head_sha: PR_HEAD });
  });

  it("refuses_number_and_ref_together_without_a_request", async () => {
    const tool = createGithubChecksTool({ fetchImpl: noRequests() });

    const { result } = await runTool(tool, { repository: "o/r", number: 1, ref: "main" });

    expect(result).toMatchObject({
      ok: false,
      error: "invalid_arguments",
      reason: "pass exactly one of number or ref",
    });
  });

  it("maps_an_exhausted_rate_limit_to_rate_limited_with_the_reset_time", async () => {
    const fake = routedFetch({
      [`${NODE}/pulls/1`]: () =>
        jsonResponse({ message: "API rate limit exceeded" }, 403, {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": "1796140800",
        }),
    });
    const tool = createGithubChecksTool({
      fetchImpl: fake.fetchImpl,
      now: () => 1_796_140_000_000,
    });

    const { result } = await runTool(tool, { repository: "nodejs/node", number: 1 });

    expect(result).toMatchObject({
      ok: false,
      error: "rate_limited",
      reset_at: "2026-12-01T16:00:00.000Z",
      retry_after_seconds: 800,
    });
  });
});
