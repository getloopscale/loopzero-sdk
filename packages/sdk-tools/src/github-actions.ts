/**
 * `github_actions` — list GitHub Actions workflow runs, list the jobs of one run, or read the end
 * of one job's log.
 *
 * Parity target: OpenClaw's `github_read` on an Actions job URL (`extensions/github/src/job-logs.ts`,
 * read 2026-12-01), which returns the bounded end of a completed job's log with its run and commit.
 * This tool adds the listing of runs (by branch, commit, event or status) and of a run's jobs, so
 * the model can find the failed job before reading it.
 *
 * Endpoints (docs.github.com "Workflow runs" and "Workflow jobs" REST API 2022-11-28, read
 * 2026-12-01): `GET /repos/{o}/{r}/actions/runs`, `GET .../actions/runs/{run_id}/jobs`,
 * `GET .../actions/jobs/{job_id}` and `GET .../actions/jobs/{job_id}/logs` (see
 * `internal/github-job-log.ts`; reading a log needs a token even on a public repository).
 *
 * Return shape (always a JSON string):
 *   - runs: `{ ok: true, mode: "runs", repository, total_count, page, per_page, next_page, items }`
 *   - jobs: `{ ok: true, mode: "jobs", repository, run_id, total_count, page, per_page, next_page,
 *        items }`, each job with its `failed_steps`
 *   - log: `{ ok: true, mode: "job_log", repository, run_id, job_id, name, status, conclusion,
 *        head_sha, url, failed_steps, log_bytes_total, log_tail, log_tail_partial, error_lines }`
 *   - `{ ok: false, error, ... }` with the codes of `github_read` plus `job_in_progress` (a log is
 *     read only once its job completed) and `log_unavailable` (the log storage did not answer as
 *     documented).
 */

import type { CustomTool } from "loopzero-sdk";

import { Tool } from "loopzero-sdk";
import { z } from "zod";

import {
  ApiRequestFailure,
  cutText,
  type FixedOriginClientSettings,
  failureResult,
  getJson,
  requirePositiveInteger,
} from "./internal/fixed-origin-client.js";
import {
  type GithubClientOptions,
  type GithubRepository,
  githubClientSettings,
  isCommitSha,
  isValidRepositoryName,
  parseRepository,
} from "./internal/github-api.js";
import { readJobLogTail } from "./internal/github-job-log.js";
import { githubWebSegments } from "./internal/github-read-target.js";
import {
  count,
  isRecord,
  type JsonRecord,
  num,
  requireArray,
  requireRecord,
  str,
} from "./internal/json-fields.js";
import { isUsableRefName } from "./internal/ref-name.js";

const FACTORY = "createGithubActionsTool";
const MAX_ERROR_LINES = 20;
const ERROR_LINE_MAX_CHARS = 500;
const ID_PATTERN = /^[1-9][0-9]{0,15}$/;

/** The run statuses and conclusions `GET /actions/runs` accepts as `status` (documented). */
const RUN_STATUS_FILTERS = [
  "completed",
  "action_required",
  "cancelled",
  "failure",
  "neutral",
  "skipped",
  "stale",
  "success",
  "timed_out",
  "in_progress",
  "queued",
  "requested",
  "waiting",
  "pending",
] as const;

/** Options for {@link createGithubActionsTool}; every one is optional. */
export interface CreateGithubActionsToolOptions extends GithubClientOptions {
  /** Name exposed to the model. Default `github_actions`. */
  name?: string;
  /** Description exposed to the model. */
  description?: string;
  /** Most bytes read from the end of a job log. Default 32768 (32 KiB). */
  maxLogBytes?: number;
}

const inputSchema = z.object({
  url: z
    .string()
    .min(1)
    .max(2048)
    .optional()
    .describe(
      "A github.com Actions URL: .../actions/runs/<run_id> lists its jobs, .../actions/runs/<run_id>/job/<job_id> reads that job's log.",
    ),
  repository: z
    .string()
    .min(3)
    .max(140)
    .optional()
    .describe("Repository as owner/repo (when no url)."),
  run_id: z.number().int().positive().optional().describe("List the jobs of this workflow run."),
  job_id: z.number().int().positive().optional().describe("Read the end of this job's log."),
  branch: z.string().max(255).optional().describe("List only runs on this branch."),
  head_sha: z.string().max(40).optional().describe("List only runs for this commit SHA."),
  event: z.string().max(64).optional().describe("List only runs of this event, e.g. push."),
  status: z
    .enum(RUN_STATUS_FILTERS)
    .optional()
    .describe("List only runs with this status or conclusion, e.g. failure."),
  per_page: z.number().int().min(1).max(100).optional().describe("Items per page (default 10)."),
  page: z.number().int().min(1).max(100).optional().describe("Page to return, from 1."),
});

type ActionsInput = z.infer<typeof inputSchema>;
type Problem = { error: "invalid_arguments" | "unsupported_url"; reason: string };

type ActionsTarget = GithubRepository &
  ({ mode: "runs" } | { mode: "jobs"; runId: number } | { mode: "job_log"; jobId: number });

const RUN_FILTERS = ["branch", "head_sha", "event", "status"] as const;

function describe(maxLogBytes: number): string {
  return (
    "Inspect GitHub Actions. With repository (owner/repo) alone, list workflow runs, newest first, " +
    "optionally filtered by branch, head_sha, event and status (e.g. failure). With run_id (or a " +
    ".../actions/runs/<id> url), list that run's jobs with their failed steps. With job_id (or a " +
    `.../actions/runs/<id>/job/<id> url), read the last ${maxLogBytes} bytes of that completed job's ` +
    "log: returns log_tail (whole lines), log_tail_partial, error_lines (the ##[error] lines found in " +
    "the tail) and failed_steps. Reading a log needs a GitHub token, even on a public repository. " +
    "Failures are { ok: false, error } with error not_found, gone (log expired), forbidden, " +
    "unauthorized, rate_limited (with reset_at and retry_after_seconds), job_in_progress, " +
    "log_unavailable, invalid_arguments or another stable code."
  );
}

function fromUrl(input: ActionsInput, url: string): ActionsTarget | Problem {
  const others = [input.repository, input.run_id, input.job_id, input.per_page, input.page];
  if ([...others, ...RUN_FILTERS.map((key) => input[key])].some((v) => v !== undefined)) {
    return { error: "invalid_arguments", reason: "pass either url, or repository with its fields" };
  }
  const [owner = "", repo = "", actions, runs, runId = "", job, jobId = "", ...rest] =
    githubWebSegments(url) ?? [];
  const isRun =
    isValidRepositoryName(owner, repo) &&
    actions === "actions" &&
    runs === "runs" &&
    ID_PATTERN.test(runId);
  if (isRun && job === undefined) return { mode: "jobs", owner, repo, runId: Number(runId) };
  if (isRun && job === "job" && ID_PATTERN.test(jobId) && rest.length === 0) {
    return { mode: "job_log", owner, repo, jobId: Number(jobId) };
  }
  return {
    error: "unsupported_url",
    reason:
      "expected https://github.com/<owner>/<repo>/actions/runs/<run_id> or .../actions/runs/<run_id>/job/<job_id>",
  };
}

function selectionProblem(input: ActionsInput): Problem | undefined {
  if (input.run_id !== undefined && input.job_id !== undefined) {
    return { error: "invalid_arguments", reason: "pass run_id or job_id, not both" };
  }
  const filters = RUN_FILTERS.filter((key) => input[key] !== undefined);
  if ((input.run_id !== undefined || input.job_id !== undefined) && filters.length > 0) {
    return {
      error: "invalid_arguments",
      reason: `${filters.join(", ")} filter the run list; they take no run_id or job_id`,
    };
  }
  return undefined;
}

function runFilterProblem(input: ActionsInput): Problem | undefined {
  if (input.branch !== undefined && !isUsableRefName(input.branch)) {
    return { error: "invalid_arguments", reason: "branch is not a usable branch name" };
  }
  if (input.head_sha !== undefined && !/^[0-9a-fA-F]{40}$/.test(input.head_sha)) {
    return { error: "invalid_arguments", reason: "head_sha must be a full 40-character SHA" };
  }
  if (input.event !== undefined && !/^[a-z_]{1,64}$/.test(input.event)) {
    return { error: "invalid_arguments", reason: "event must be a GitHub event name, e.g. push" };
  }
  return undefined;
}

function fromFields(input: ActionsInput): ActionsTarget | Problem {
  if (input.repository === undefined) {
    return { error: "invalid_arguments", reason: "repository (owner/repo) or url is required" };
  }
  const repository = parseRepository(input.repository);
  if (repository === undefined) {
    return { error: "invalid_arguments", reason: "repository must be owner/repo" };
  }
  const problem = selectionProblem(input) ?? runFilterProblem(input);
  if (problem !== undefined) return problem;
  if (input.job_id !== undefined) return { mode: "job_log", ...repository, jobId: input.job_id };
  if (input.run_id !== undefined) return { mode: "jobs", ...repository, runId: input.run_id };
  return { mode: "runs", ...repository };
}

function paging(input: ActionsInput) {
  return { page: input.page ?? 1, perPage: input.per_page ?? 10 };
}

function nextPage(total: number, page: number, perPage: number): number | null {
  return page * perPage < total ? page + 1 : null;
}

function mapRun(raw: unknown) {
  const run = requireRecord(raw, "workflow run");
  return {
    id: num(run.id),
    name: str(run.name),
    title: str(run.display_title),
    event: str(run.event),
    status: str(run.status),
    conclusion: str(run.conclusion),
    branch: str(run.head_branch),
    head_sha: str(run.head_sha),
    run_number: num(run.run_number),
    run_attempt: num(run.run_attempt),
    url: str(run.html_url),
    created_at: str(run.created_at),
    updated_at: str(run.updated_at),
  };
}

function failedSteps(steps: unknown): Array<{ number: number | null; name: string | null }> {
  if (!Array.isArray(steps)) return [];
  return steps
    .filter((step) => isRecord(step) && step.conclusion === "failure")
    .map((step) => ({ number: num(step.number), name: str(step.name) }));
}

function mapJob(raw: unknown) {
  const job = requireRecord(raw, "workflow job");
  return {
    id: num(job.id),
    name: str(job.name),
    status: str(job.status),
    conclusion: str(job.conclusion),
    started_at: str(job.started_at),
    completed_at: str(job.completed_at),
    url: str(job.html_url),
    failed_steps: failedSteps(job.steps),
  };
}

async function listRuns(
  settings: FixedOriginClientSettings,
  repoPath: string,
  input: ActionsInput,
  signal: AbortSignal | undefined,
): Promise<JsonRecord> {
  const { page, perPage } = paging(input);
  const params = new URLSearchParams();
  for (const key of RUN_FILTERS) {
    const value = input[key];
    if (value !== undefined) params.set(key, value);
  }
  params.set("per_page", String(perPage));
  params.set("page", String(page));
  const { value } = await getJson(settings, `${repoPath}/actions/runs?${params}`, { signal });
  const body = requireRecord(value, "workflow run list");
  const total = count(body.total_count);
  return {
    mode: "runs",
    total_count: total,
    page,
    per_page: perPage,
    next_page: nextPage(total, page, perPage),
    items: requireArray(body.workflow_runs, "workflow_runs").map(mapRun),
  };
}

async function listJobs(
  settings: FixedOriginClientSettings,
  repoPath: string,
  runId: number,
  input: ActionsInput,
  signal: AbortSignal | undefined,
): Promise<JsonRecord> {
  const { page, perPage } = paging(input);
  const query = `filter=latest&per_page=${perPage}&page=${page}`;
  const { value } = await getJson(settings, `${repoPath}/actions/runs/${runId}/jobs?${query}`, {
    signal,
  });
  const body = requireRecord(value, "workflow job list");
  const total = count(body.total_count);
  return {
    mode: "jobs",
    run_id: runId,
    total_count: total,
    page,
    per_page: perPage,
    next_page: nextPage(total, page, perPage),
    items: requireArray(body.jobs, "jobs").map(mapJob),
  };
}

function errorLines(text: string): string[] {
  return text
    .split("\n")
    .filter((line) => line.includes("##[error]"))
    .slice(-MAX_ERROR_LINES)
    .map((line) => cutText(line, ERROR_LINE_MAX_CHARS).text);
}

function withTokenHint(err: unknown, authenticated: boolean): unknown {
  if (authenticated || !(err instanceof ApiRequestFailure) || err.code !== "forbidden") return err;
  return new ApiRequestFailure("forbidden", {
    ...err.detail,
    hint: "GitHub serves job logs only to an authenticated caller, even for a public repository; pass a token",
  });
}

async function readJobLog(
  settings: FixedOriginClientSettings,
  authenticated: boolean,
  repoPath: string,
  jobId: number,
  maxLogBytes: number,
  signal: AbortSignal | undefined,
): Promise<JsonRecord> {
  const { value } = await getJson(settings, `${repoPath}/actions/jobs/${jobId}`, { signal });
  const job = requireRecord(value, "workflow job");
  const runUrl = str(job.run_url) ?? "";
  if (num(job.id) !== jobId || !runUrl.toLowerCase().includes(`${repoPath.toLowerCase()}/`)) {
    throw new ApiRequestFailure("invalid_response", {
      reason: "GitHub answered with a different job or repository",
    });
  }
  const status = str(job.status);
  if (status !== "completed") {
    throw new ApiRequestFailure("job_in_progress", {
      job_id: jobId,
      job_status: status ?? "unknown",
      reason: "a job log is read once the job completed",
    });
  }
  const headSha = str(job.head_sha);
  let tail: Awaited<ReturnType<typeof readJobLogTail>>;
  try {
    tail = await readJobLogTail(settings, repoPath, jobId, maxLogBytes, signal);
  } catch (err) {
    throw withTokenHint(err, authenticated);
  }
  return {
    mode: "job_log",
    run_id: num(job.run_id),
    job_id: jobId,
    name: str(job.name),
    workflow_name: str(job.workflow_name),
    status,
    conclusion: str(job.conclusion),
    head_sha: headSha !== null && isCommitSha(headSha) ? headSha : null,
    url: str(job.html_url),
    failed_steps: failedSteps(job.steps),
    log_bytes_total: tail.totalBytes,
    log_tail: tail.text,
    log_tail_partial: tail.startByte > 0,
    error_lines: errorLines(tail.text),
  };
}

interface RunContext {
  settings: FixedOriginClientSettings;
  authenticated: boolean;
  repoPath: string;
  input: ActionsInput;
  maxLogBytes: number;
  signal: AbortSignal | undefined;
}

function runTarget(target: ActionsTarget, run: RunContext): Promise<JsonRecord> {
  if (target.mode === "runs") return listRuns(run.settings, run.repoPath, run.input, run.signal);
  if (target.mode === "jobs") {
    return listJobs(run.settings, run.repoPath, target.runId, run.input, run.signal);
  }
  return readJobLog(
    run.settings,
    run.authenticated,
    run.repoPath,
    target.jobId,
    run.maxLogBytes,
    run.signal,
  );
}

/**
 * Build the `github_actions` tool. Lists runs and jobs of public repositories anonymously (60
 * requests per hour per IP); reading a job log needs `token` (GitHub answers 403 to an anonymous
 * log download, observed 2026-12-01). API requests go only to `https://api.github.com`; the log
 * itself is read from GitHub's signed storage URL without the token. Read-only: it never re-runs,
 * cancels or otherwise changes a workflow.
 *
 * Throws `RangeError` at construction for a non-positive or fractional numeric option, or a blank
 * token or one with a control character. After construction every failure is a typed
 * `{ ok: false, error }` result, and neither the token nor the signed log URL is ever echoed.
 */
export function createGithubActionsTool(opts?: CreateGithubActionsToolOptions): CustomTool {
  const { settings, authenticated } = githubClientSettings(FACTORY, opts);
  const maxLogBytes = requirePositiveInteger(FACTORY, "maxLogBytes", opts?.maxLogBytes ?? 32_768);
  return Tool.create({
    name: opts?.name ?? "github_actions",
    description: opts?.description ?? describe(maxLogBytes),
    inputSchema,
    handler: async (input, ctx) => {
      const target = input.url === undefined ? fromFields(input) : fromUrl(input, input.url);
      if ("error" in target) return JSON.stringify({ ok: false, ...target });
      const repository = `${target.owner}/${target.repo}`;
      const repoPath = `/repos/${repository}`;
      const signal = ctx?.signal;
      try {
        const result = await runTarget(target, {
          settings,
          authenticated,
          repoPath,
          input,
          maxLogBytes,
          signal,
        });
        return JSON.stringify({ ok: true, repository, ...result });
      } catch (err) {
        return failureResult(err, { repository });
      }
    },
  });
}
