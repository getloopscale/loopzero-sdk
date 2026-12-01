/**
 * `github_checks` — the CI state of a pull request's head commit, or of any branch, tag or SHA:
 * every check run and every commit status, with one overall state.
 *
 * Parity target: OpenClaw's PR checks in `github_read` (`extensions/github/src/detail-checks.ts`,
 * read 2026-12-01), which merges the latest check runs and the legacy commit statuses of a pull
 * request's head. This tool reads them for a pull request or for any ref, and reports a failure to
 * read them as a typed error instead of an "unavailable" summary.
 *
 * Endpoints (docs.github.com "Check runs" and "Commit statuses" REST API 2022-11-28, read
 * 2026-12-01): `GET /repos/{o}/{r}/pulls/{n}` for the head SHA,
 * `GET /repos/{o}/{r}/commits/{ref}/check-runs?filter=latest&per_page=100` and
 * `GET /repos/{o}/{r}/commits/{ref}/status?per_page=100`. The combined status of a commit with no
 * status at all is `pending` with `total_count: 0` (observed 2026-12-01); that empty answer is not
 * read as pending work here.
 *
 * Return shape (always a JSON string):
 *   - `{ ok: true, repository, number, ref, head_sha, state, counts, checks, total, truncated }` with
 *     `state` one of `failure`, `pending`, `success`, `neutral`, `none` (nothing reported) or
 *     `incomplete` (no failure or pending seen, but not every check could be read or classified)
 *   - `{ ok: false, error, ... }` with the codes of `github_read`.
 */

import type { CustomTool } from "loopzero-sdk";

import { Tool } from "loopzero-sdk";
import { z } from "zod";

import {
  ApiRequestFailure,
  type FixedOriginClientSettings,
  failureResult,
  getJson,
} from "./internal/fixed-origin-client.js";
import {
  type GithubClientOptions,
  type GithubRepository,
  githubClientSettings,
  isCommitSha,
  isValidRepositoryName,
  parseRepository,
} from "./internal/github-api.js";
import { githubWebSegments } from "./internal/github-read-target.js";
import {
  count,
  isRecord,
  type JsonRecord,
  requireArray,
  requireRecord,
  str,
} from "./internal/json-fields.js";
import { isUsableRefName } from "./internal/ref-name.js";

const FACTORY = "createGithubChecksTool";
const PAGE_SIZE = 100;
const NAME_MAX_CHARS = 256;

/** How one check run or commit status stands. */
export type GithubCheckState = "failure" | "pending" | "success" | "neutral" | "unknown";

/** Options for {@link createGithubChecksTool}; every one is optional. */
export interface CreateGithubChecksToolOptions extends GithubClientOptions {
  /** Name exposed to the model. Default `github_checks`. */
  name?: string;
  /** Description exposed to the model. */
  description?: string;
}

const inputSchema = z.object({
  url: z
    .string()
    .min(1)
    .max(2048)
    .optional()
    .describe("A github.com pull request (.../pull/<n>) or commit (.../commit/<sha>) URL."),
  repository: z
    .string()
    .min(3)
    .max(140)
    .optional()
    .describe("Repository as owner/repo (when no url)."),
  number: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Pull request number: checks of its head commit."),
  ref: z.string().max(255).optional().describe("Branch, tag or commit SHA to read checks for."),
});

type ChecksInput = z.infer<typeof inputSchema>;
type Problem = { error: "invalid_arguments" | "unsupported_url"; reason: string };
type ChecksTarget = GithubRepository & ({ number: number } | { ref: string });

const DESCRIPTION =
  "Read the CI state of a GitHub pull request or commit: every check run (GitHub Actions and apps) " +
  "and every commit status, failures first. Pass url (.../pull/<n> or .../commit/<sha>), or " +
  "repository (owner/repo) with number (a pull request: its head commit) or ref (branch, tag or " +
  "SHA). Returns { ok, head_sha, state, counts, checks, total, truncated } where state is failure, " +
  "pending, success, neutral, none (no checks reported) or incomplete (nothing failed or pending " +
  "among what could be read, but not everything could). Each check has source (check_run or " +
  "status), name, state, status, conclusion and url. Failures are { ok: false, error } with error " +
  "not_found, validation_failed (unknown ref), unauthorized, forbidden, rate_limited (with reset_at " +
  "and retry_after_seconds), invalid_arguments or another stable code.";

const RUN_CONCLUSIONS: Readonly<Record<string, GithubCheckState>> = {
  success: "success",
  neutral: "neutral",
  skipped: "neutral",
  failure: "failure",
  cancelled: "failure",
  timed_out: "failure",
  action_required: "failure",
  startup_failure: "failure",
  stale: "failure",
};

const STATUS_STATES: Readonly<Record<string, GithubCheckState>> = {
  success: "success",
  pending: "pending",
  failure: "failure",
  error: "failure",
};

const STATE_ORDER: Readonly<Record<GithubCheckState, number>> = {
  failure: 0,
  pending: 1,
  unknown: 2,
  success: 3,
  neutral: 4,
};

const UNSUPPORTED_CHECKS_URL: Problem = {
  error: "unsupported_url",
  reason: "expected https://github.com/<owner>/<repo>/pull/<n> or .../commit/<sha>",
};

function targetFromSegments(segments: string[]): ChecksTarget | Problem {
  const [owner = "", repo = "", section, id = "", ...rest] = segments;
  if (!isValidRepositoryName(owner, repo)) return UNSUPPORTED_CHECKS_URL;
  // `/pull/<n>/checks` and `/pull/<n>/files` name the same pull request.
  if (section === "pull" && rest.length <= 1 && /^[1-9][0-9]{0,9}$/.test(id)) {
    return { owner, repo, number: Number(id) };
  }
  if (section === "commit" && rest.length === 0 && isCommitSha(id)) return { owner, repo, ref: id };
  return UNSUPPORTED_CHECKS_URL;
}

function fromUrl(input: ChecksInput, url: string): ChecksTarget | Problem {
  if ([input.repository, input.number, input.ref].some((value) => value !== undefined)) {
    return { error: "invalid_arguments", reason: "pass either url, or repository with its fields" };
  }
  return targetFromSegments(githubWebSegments(url) ?? []);
}

function fromFields(input: ChecksInput): ChecksTarget | Problem {
  if (input.repository === undefined) {
    return { error: "invalid_arguments", reason: "repository (owner/repo) or url is required" };
  }
  const repository = parseRepository(input.repository);
  if (repository === undefined) {
    return { error: "invalid_arguments", reason: "repository must be owner/repo" };
  }
  if ((input.number === undefined) === (input.ref === undefined)) {
    return { error: "invalid_arguments", reason: "pass exactly one of number or ref" };
  }
  if (input.number !== undefined) return { ...repository, number: input.number };
  const ref = input.ref ?? "";
  if (!isUsableRefName(ref)) {
    return { error: "invalid_arguments", reason: "ref is not a usable branch, tag or SHA" };
  }
  return { ...repository, ref };
}

function checkRunState(run: JsonRecord): GithubCheckState {
  if (run.status !== "completed") return "pending";
  const conclusion = str(run.conclusion);
  return (conclusion === null ? undefined : RUN_CONCLUSIONS[conclusion]) ?? "unknown";
}

function mapCheckRun(raw: unknown) {
  const run = requireRecord(raw, "check run");
  return {
    source: "check_run" as const,
    name: (str(run.name) ?? "").slice(0, NAME_MAX_CHARS),
    state: checkRunState(run),
    status: str(run.status),
    conclusion: str(run.conclusion),
    app: isRecord(run.app) ? str(run.app.slug) : null,
    url: str(run.html_url) ?? str(run.details_url),
    started_at: str(run.started_at),
    completed_at: str(run.completed_at),
  };
}

function mapStatus(raw: unknown) {
  const status = requireRecord(raw, "commit status");
  const state = str(status.state);
  return {
    source: "status" as const,
    name: (str(status.context) ?? "").slice(0, NAME_MAX_CHARS),
    state: (state === null ? undefined : STATUS_STATES[state]) ?? ("unknown" as GithubCheckState),
    status: state,
    conclusion: null,
    app: null,
    url: str(status.target_url),
    started_at: str(status.created_at),
    completed_at: str(status.updated_at),
  };
}

type CheckItem = ReturnType<typeof mapCheckRun> | ReturnType<typeof mapStatus>;

function overallState(counts: Record<GithubCheckState, number>, truncated: boolean): string {
  if (counts.failure > 0) return "failure";
  if (counts.pending > 0) return "pending";
  if (truncated || counts.unknown > 0) return "incomplete";
  if (counts.success > 0) return "success";
  return counts.neutral > 0 ? "neutral" : "none";
}

async function headOfPull(
  settings: FixedOriginClientSettings,
  repoPath: string,
  number: number,
  signal: AbortSignal | undefined,
): Promise<string> {
  const { value } = await getJson(settings, `${repoPath}/pulls/${number}`, { signal });
  const pull = requireRecord(value, "pull request");
  const sha = isRecord(pull.head) ? str(pull.head.sha) : null;
  if (sha === null || !/^[0-9a-f]{40}$/i.test(sha)) {
    throw new ApiRequestFailure("invalid_response", {
      reason: `pull request ${number} answered without a head SHA`,
    });
  }
  return sha;
}

async function readChecks(
  settings: FixedOriginClientSettings,
  target: ChecksTarget,
  signal: AbortSignal | undefined,
): Promise<JsonRecord> {
  const repoPath = `/repos/${target.owner}/${target.repo}`;
  const ref =
    "number" in target ? await headOfPull(settings, repoPath, target.number, signal) : target.ref;
  const commitPath = `${repoPath}/commits/${encodeURIComponent(ref)}`;
  const runsAnswer = await getJson(
    settings,
    `${commitPath}/check-runs?filter=latest&per_page=${PAGE_SIZE}`,
    { signal },
  );
  const statusAnswer = await getJson(settings, `${commitPath}/status?per_page=${PAGE_SIZE}`, {
    signal,
  });
  const runsBody = requireRecord(runsAnswer.value, "check run list");
  const statusBody = requireRecord(statusAnswer.value, "combined status");
  const runs = requireArray(runsBody.check_runs, "check_runs").map(mapCheckRun);
  const statuses = requireArray(statusBody.statuses, "statuses").map(mapStatus);
  const truncated =
    count(runsBody.total_count) > runs.length || count(statusBody.total_count) > statuses.length;
  const checks: CheckItem[] = [...runs, ...statuses].sort(
    (a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.name.localeCompare(b.name),
  );
  const counts: Record<GithubCheckState, number> = {
    failure: 0,
    pending: 0,
    unknown: 0,
    success: 0,
    neutral: 0,
  };
  for (const check of checks) counts[check.state] += 1;
  return {
    ok: true,
    repository: `${target.owner}/${target.repo}`,
    number: "number" in target ? target.number : null,
    ref: "ref" in target ? target.ref : null,
    head_sha: "number" in target ? ref : str(statusBody.sha),
    state: overallState(counts, truncated),
    counts,
    total: count(runsBody.total_count) + count(statusBody.total_count),
    truncated,
    checks,
  };
}

/**
 * Build the `github_checks` tool. Reads public repositories anonymously (60 requests per hour per
 * IP; one call costs two or three); pass `token` for private repositories and 5,000 requests per
 * hour. Requests go only to `https://api.github.com`. Read-only: it never re-runs a check.
 *
 * Throws `RangeError` at construction for a non-positive or fractional numeric option, or a blank
 * token or one with a control character. After construction every failure is a typed
 * `{ ok: false, error }` result, and the token is never echoed.
 */
export function createGithubChecksTool(opts?: CreateGithubChecksToolOptions): CustomTool {
  const { settings } = githubClientSettings(FACTORY, opts);
  return Tool.create({
    name: opts?.name ?? "github_checks",
    description: opts?.description ?? DESCRIPTION,
    inputSchema,
    handler: async (input, ctx) => {
      const target = input.url === undefined ? fromFields(input) : fromUrl(input, input.url);
      if ("error" in target) return JSON.stringify({ ok: false, ...target });
      try {
        return JSON.stringify(await readChecks(settings, target, ctx?.signal));
      } catch (err) {
        return failureResult(err, { repository: `${target.owner}/${target.repo}` });
      }
    },
  });
}
