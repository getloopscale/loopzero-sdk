/**
 * `github_commits`, `github_actions` and `github_checks` against the real GitHub REST API, with no
 * fake in between. Read-only: every call is a GET.
 *
 * Skipped unless `LOOPZERO_LIVE_GITHUB=1` (the `LOOPZERO_LIVE_*` convention of
 * `hub-tools-live.test.ts`). `GITHUB_TOKEN` is read here and never printed; the suites that need it
 * (job logs are served only to an authenticated caller) are skipped without it.
 *
 * `getloopscale/loopzero` has GitHub Actions disabled and no pull request (observed 2026-12-01), so
 * the run, job-log and pull-request checks read `nodejs/node`, picking whatever failed run and open
 * pull request are newest at the time of the run.
 */

import { describe, expect, it } from "vitest";

import { createGithubActionsTool } from "../src/github-actions.js";
import { createGithubChecksTool } from "../src/github-checks.js";
import { createGithubCommitsTool } from "../src/github-commits.js";
import { createGithubSearchTool } from "../src/github-search.js";
import { runTool } from "./hub-recordings.js";

const live = process.env.LOOPZERO_LIVE_GITHUB === "1";
const token = (process.env.GITHUB_TOKEN ?? "").trim();
const TIMEOUT = 60_000;
const OWN = "getloopscale/loopzero";
const BUSY = "nodejs/node";

function withToken() {
  return token === "" ? {} : { token };
}

describe.skipIf(!live)("live: github_commits and github_checks on getloopscale/loopzero", () => {
  it("lists_the_workspace_history_and_reads_its_newest_commit", { timeout: TIMEOUT }, async () => {
    const tool = createGithubCommitsTool(withToken());

    const listed = await runTool(tool, { repository: OWN, ref: "workspace", per_page: 2 });
    const newest = (listed.result.items as Array<Record<string, unknown>>)[0];
    const read = await runTool(tool, { repository: OWN, commit: String(newest?.sha) });

    expect(listed.result).toMatchObject({ ok: true, mode: "list", next_page: 2 });
    expect(read.result).toMatchObject({ ok: true, mode: "read", sha: newest?.sha });
    expect(Number(read.result.files_total)).toBeGreaterThan(0);
    if (token !== "") expect(read.raw).not.toContain(token);
  });

  it("reports_an_unknown_commit_as_validation_failed", { timeout: TIMEOUT }, async () => {
    const { result } = await runTool(createGithubCommitsTool(withToken()), {
      repository: OWN,
      commit: "no-such-branch-for-a-live-test",
    });

    expect(result).toMatchObject({ ok: false, error: "validation_failed", status: 422 });
  });

  it("lists_no_runs_for_a_repository_with_actions_disabled", { timeout: TIMEOUT }, async () => {
    const { result } = await runTool(createGithubActionsTool(withToken()), { repository: OWN });

    expect(result).toMatchObject({ ok: true, mode: "runs", total_count: 0, items: [] });
  });

  it("reads_the_checks_of_the_workspace_branch", { timeout: TIMEOUT }, async () => {
    const { result } = await runTool(createGithubChecksTool(withToken()), {
      repository: OWN,
      ref: "workspace",
    });

    expect(result).toMatchObject({ ok: true, ref: "workspace" });
    expect(String(result.head_sha)).toMatch(/^[0-9a-f]{40}$/);
    expect(["none", "success", "failure", "pending", "neutral", "incomplete"]).toContain(
      result.state,
    );
  });
});

describe.skipIf(!live)("live: github_actions and github_checks on nodejs/node", () => {
  it("refuses_an_anonymous_job_log_read_as_forbidden_with_a_hint", {
    timeout: TIMEOUT,
  }, async () => {
    const actions = createGithubActionsTool(withToken());
    const runs = await runTool(actions, { repository: BUSY, status: "failure", per_page: 1 });
    const runId = Number((runs.result.items as Array<Record<string, unknown>>)[0]?.id);
    const jobs = await runTool(actions, { repository: BUSY, run_id: runId });
    const jobId = Number((jobs.result.items as Array<Record<string, unknown>>)[0]?.id);

    const { result } = await runTool(createGithubActionsTool(), {
      repository: BUSY,
      job_id: jobId,
    });

    expect(result).toMatchObject({ ok: false, error: "forbidden", status: 403 });
    expect(String(result.hint)).toContain("token");
  });

  it("reads_the_checks_of_the_newest_open_pull_request", { timeout: TIMEOUT }, async () => {
    const search = await runTool(createGithubSearchTool(withToken()), {
      scope: "issues",
      query: "is:pr is:open",
      repository: BUSY,
      per_page: 1,
    });
    const number = Number((search.result.items as Array<Record<string, unknown>>)[0]?.number);

    const { result } = await runTool(createGithubChecksTool(withToken()), {
      repository: BUSY,
      number,
    });

    expect(result).toMatchObject({ ok: true, number });
    expect(String(result.head_sha)).toMatch(/^[0-9a-f]{40}$/);
    expect(Number(result.total)).toBeGreaterThanOrEqual((result.checks as unknown[]).length);
  });
});

describe.skipIf(!live || token === "")("live: github_actions job log with GITHUB_TOKEN", () => {
  it("reads_the_tail_of_a_failed_job_of_the_newest_failed_run", { timeout: TIMEOUT }, async () => {
    const actions = createGithubActionsTool({ token, maxLogBytes: 16_384 });
    const runs = await runTool(actions, { repository: BUSY, status: "failure", per_page: 5 });
    const run = (runs.result.items as Array<Record<string, unknown>>).find(
      (item) => item.status === "completed",
    );
    const jobs = await runTool(actions, { repository: BUSY, run_id: Number(run?.id) });
    const failed = (jobs.result.items as Array<Record<string, unknown>>).find(
      (job) => job.conclusion === "failure",
    );

    const { result, raw } = await runTool(actions, {
      repository: BUSY,
      job_id: Number(failed?.id),
    });

    expect(result).toMatchObject({ ok: true, mode: "job_log", conclusion: "failure" });
    expect(Number(result.log_bytes_total)).toBeGreaterThan(0);
    expect(String(result.log_tail).length).toBeGreaterThan(0);
    expect(raw).not.toContain(token);
    expect(raw).not.toContain("blob.core.windows.net");
  });
});
