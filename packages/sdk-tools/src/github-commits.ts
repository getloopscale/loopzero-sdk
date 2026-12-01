/**
 * `github_commits` — list the commits of a GitHub repository, or read one commit with a summary of
 * the files it changed.
 *
 * Parity target: OpenClaw's `github_read` on a commit URL (`extensions/github/src/targets.ts` and
 * `src/detail.ts`, read 2026-12-01), which returns a commit's message and file changes. This tool
 * also lists history from a branch, tag or SHA, optionally filtered by path, author and dates.
 *
 * Endpoints (docs.github.com "Commits" REST API 2022-11-28, read 2026-12-01):
 *   - `GET /repos/{o}/{r}/commits` with `sha`, `path`, `author`, `since`, `until`, `per_page` (at
 *     most 100) and `page`; a next page is announced in the `Link` header.
 *   - `GET /repos/{o}/{r}/commits/{ref}`, whose `files` list holds at most 300 entries per page.
 *     An unknown ref answers 422 `No commit found for SHA: ...` (observed 2026-12-01).
 *
 * Return shape (always a JSON string):
 *   - list: `{ ok: true, mode: "list", repository, ref, path, page, per_page, next_page, items }`
 *   - read: `{ ok: true, mode: "read", repository, sha, url, message, message_truncated, author,
 *        committer, parents, stats, files, files_total, files_truncated, files_may_be_incomplete }`
 *   - `{ ok: false, error, ... }` with the codes of `github_read`.
 */

import type { CustomTool } from "loopzero-sdk";

import { Tool } from "loopzero-sdk";
import { z } from "zod";

import {
  cutText,
  type FixedOriginClientSettings,
  failureResult,
  getJson,
  requirePositiveInteger,
} from "./internal/fixed-origin-client.js";
import {
  encodeRepositoryPath,
  type GithubClientOptions,
  type GithubRepository,
  githubClientSettings,
  hasNextPageLink,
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

const FACTORY = "createGithubCommitsTool";
/** GitHub returns at most this many files for one commit page (documented). */
const GITHUB_COMMIT_FILES_PAGE = 300;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

/** Options for {@link createGithubCommitsTool}; every one is optional. */
export interface CreateGithubCommitsToolOptions extends GithubClientOptions {
  /** Name exposed to the model. Default `github_commits`. */
  name?: string;
  /** Description exposed to the model. */
  description?: string;
  /** Longest commit message returned when reading one commit, in code points. Default 8000. */
  maxMessageChars?: number;
  /** Most changed files returned when reading one commit. Default 100. */
  maxFiles?: number;
  /** Longest patch returned per file when `include_patch` is set, in code points. Default 4000. */
  maxPatchChars?: number;
}

interface Limits {
  maxMessageChars: number;
  maxFiles: number;
  maxPatchChars: number;
}

const inputSchema = z.object({
  url: z
    .string()
    .min(1)
    .max(2048)
    .optional()
    .describe("A github.com commit URL (https://github.com/<owner>/<repo>/commit/<sha>)."),
  repository: z
    .string()
    .min(3)
    .max(140)
    .optional()
    .describe("Repository as owner/repo (when no url)."),
  commit: z
    .string()
    .max(255)
    .optional()
    .describe("Read this one commit (SHA, branch or tag) with its changed files."),
  ref: z
    .string()
    .max(255)
    .optional()
    .describe("List history starting at this branch, tag or SHA; default is the default branch."),
  path: z.string().max(1024).optional().describe("List only commits touching this path."),
  author: z
    .string()
    .max(256)
    .optional()
    .describe("List only commits by this GitHub login or email."),
  since: z.string().max(40).optional().describe("List commits after this ISO 8601 date."),
  until: z.string().max(40).optional().describe("List commits before this ISO 8601 date."),
  per_page: z.number().int().min(1).max(100).optional().describe("Commits per page (default 20)."),
  page: z.number().int().min(1).max(100).optional().describe("Page to return, from 1."),
  include_patch: z
    .boolean()
    .optional()
    .describe("When reading one commit, include each file's diff hunk (bounded)."),
});

type CommitsInput = z.infer<typeof inputSchema>;

type Problem = { error: "invalid_arguments" | "unsupported_url"; reason: string };

interface ReadTarget extends GithubRepository {
  mode: "read";
  commit: string;
}

interface ListTarget extends GithubRepository {
  mode: "list";
  query: string;
}

const LIST_ONLY_FIELDS = ["ref", "path", "author", "since", "until", "per_page", "page"] as const;

function describe(limits: Limits): string {
  return (
    "List or read GitHub commits. To read one commit, pass url (https://github.com/<owner>/<repo>/" +
    "commit/<sha>) or repository (owner/repo) with commit (a SHA, branch or tag): returns the message, " +
    `author, parents, stats and up to ${limits.maxFiles} changed files with status, additions and ` +
    `deletions (include_patch: true adds each diff hunk, cut at ${limits.maxPatchChars} characters). ` +
    "To list history, pass repository with optional ref, path, author, since and until (ISO 8601), " +
    "per_page (1-100, default 20) and page: returns { items, next_page } with each commit's sha, title, " +
    "author and date. Failures are { ok: false, error } with error not_found, validation_failed (an " +
    "unknown commit), unauthorized, forbidden, rate_limited (with reset_at and retry_after_seconds), " +
    "invalid_arguments or another stable code."
  );
}

function fromUrl(input: CommitsInput, url: string): ReadTarget | Problem {
  const others = [input.repository, input.commit, ...LIST_ONLY_FIELDS.map((key) => input[key])];
  if (others.some((value) => value !== undefined)) {
    return { error: "invalid_arguments", reason: "pass either url, or repository with its fields" };
  }
  const [owner = "", repo = "", section, sha, ...rest] = githubWebSegments(url) ?? [];
  if (
    !isValidRepositoryName(owner, repo) ||
    section !== "commit" ||
    sha === undefined ||
    !isCommitSha(sha) ||
    rest.length > 0
  ) {
    return {
      error: "unsupported_url",
      reason: "expected https://github.com/<owner>/<repo>/commit/<sha>",
    };
  }
  return { mode: "read", owner, repo, commit: sha };
}

function invalid(reason: string): Problem {
  return { error: "invalid_arguments", reason };
}

/** Each check returns the value to send, or the problem with it. */
type ParamCheck = (value: string) => string | Problem;

const checkRef: ParamCheck = (value) =>
  isUsableRefName(value) ? value : invalid("ref is not a usable branch, tag or SHA");

const checkPath: ParamCheck = (value) => {
  const encoded = encodeRepositoryPath(value);
  return encoded === undefined || encoded === ""
    ? invalid("path is empty or has a '.', '..' segment")
    : decodeURIComponent(encoded);
};

const checkAuthor: ParamCheck = (value) =>
  value.trim() === "" || /\p{Cc}/u.test(value)
    ? invalid("author must be a login or an email")
    : value.trim();

function checkDate(field: string): ParamCheck {
  return (value) =>
    ISO_DATE.test(value) && !Number.isNaN(Date.parse(value))
      ? value
      : invalid(`${field} must be an ISO 8601 date`);
}

/** Input field, the query parameter GitHub names it, and its check. */
const LIST_PARAMS = [
  ["ref", "sha", checkRef],
  ["path", "path", checkPath],
  ["author", "author", checkAuthor],
  ["since", "since", checkDate("since")],
  ["until", "until", checkDate("until")],
] as const;

function listQuery(input: CommitsInput): string | Problem {
  const params = new URLSearchParams();
  for (const [field, param, check] of LIST_PARAMS) {
    const value = input[field];
    if (value === undefined) continue;
    const checked = check(value);
    if (typeof checked !== "string") return checked;
    params.set(param, checked);
  }
  params.set("per_page", String(input.per_page ?? 20));
  params.set("page", String(input.page ?? 1));
  return params.toString();
}

function fromFields(input: CommitsInput): ReadTarget | ListTarget | Problem {
  if (input.repository === undefined) {
    return { error: "invalid_arguments", reason: "repository (owner/repo) or url is required" };
  }
  const repository = parseRepository(input.repository);
  if (repository === undefined) {
    return { error: "invalid_arguments", reason: "repository must be owner/repo" };
  }
  if (input.commit !== undefined) {
    const listFields = LIST_ONLY_FIELDS.filter((key) => input[key] !== undefined);
    if (listFields.length > 0) {
      return {
        error: "invalid_arguments",
        reason: `commit reads one commit; it takes no ${listFields.join(", ")}`,
      };
    }
    if (!isUsableRefName(input.commit)) {
      return { error: "invalid_arguments", reason: "commit is not a usable SHA, branch or tag" };
    }
    return { mode: "read", ...repository, commit: input.commit };
  }
  const query = listQuery(input);
  return typeof query === "string" ? { mode: "list", ...repository, query } : query;
}

function person(gitPerson: unknown, account: unknown) {
  const git = isRecord(gitPerson) ? gitPerson : {};
  return {
    name: str(git.name),
    login: isRecord(account) ? str(account.login) : null,
    date: str(git.date),
  };
}

function parentShas(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((parent) => (isRecord(parent) ? str(parent.sha) : null))
    .filter((sha) => sha !== null);
}

function mapListItem(raw: unknown) {
  const item = requireRecord(raw, "commit");
  const commit = isRecord(item.commit) ? item.commit : {};
  const message = str(commit.message) ?? "";
  return {
    sha: str(item.sha),
    url: str(item.html_url),
    title: message.split("\n", 1)[0] ?? "",
    author: person(commit.author, item.author),
    parents: parentShas(item.parents),
  };
}

function mapFile(raw: unknown, includePatch: boolean, limits: Limits) {
  const file = requireRecord(raw, "changed file");
  const base = {
    filename: str(file.filename),
    previous_filename: str(file.previous_filename),
    status: str(file.status),
    additions: count(file.additions),
    deletions: count(file.deletions),
    changes: count(file.changes),
  };
  if (!includePatch) return base;
  // GitHub omits `patch` for a binary file and for a diff too large to render.
  if (typeof file.patch !== "string") return { ...base, patch: null, patch_truncated: false };
  const patch = cutText(file.patch, limits.maxPatchChars);
  return { ...base, patch: patch.text, patch_truncated: patch.truncated };
}

async function readCommit(
  settings: FixedOriginClientSettings,
  target: ReadTarget,
  includePatch: boolean,
  limits: Limits,
  signal: AbortSignal | undefined,
): Promise<JsonRecord> {
  const path = `/repos/${target.owner}/${target.repo}/commits/${encodeURIComponent(target.commit)}`;
  const { value } = await getJson(settings, path, { signal });
  const item = requireRecord(value, "commit");
  const commit = requireRecord(item.commit, "commit.commit");
  const files = Array.isArray(item.files) ? item.files : [];
  const stats = isRecord(item.stats) ? item.stats : {};
  const message = cutText(commit.message, limits.maxMessageChars);
  return {
    ok: true,
    mode: "read",
    repository: `${target.owner}/${target.repo}`,
    sha: str(item.sha),
    url: str(item.html_url),
    message: message.text,
    message_truncated: message.truncated,
    author: person(commit.author, item.author),
    committer: person(commit.committer, item.committer),
    parents: parentShas(item.parents),
    stats: {
      additions: count(stats.additions),
      deletions: count(stats.deletions),
      total: count(stats.total),
    },
    files: files.slice(0, limits.maxFiles).map((raw) => mapFile(raw, includePatch, limits)),
    files_total: files.length,
    files_truncated: files.length > limits.maxFiles,
    // A full first page may hide more files behind GitHub's own pagination of this list.
    files_may_be_incomplete: files.length >= GITHUB_COMMIT_FILES_PAGE,
  };
}

async function listCommits(
  settings: FixedOriginClientSettings,
  target: ListTarget,
  input: CommitsInput,
  signal: AbortSignal | undefined,
): Promise<JsonRecord> {
  const path = `/repos/${target.owner}/${target.repo}/commits?${target.query}`;
  const { value, headers } = await getJson(settings, path, { signal });
  const page = input.page ?? 1;
  return {
    ok: true,
    mode: "list",
    repository: `${target.owner}/${target.repo}`,
    ref: input.ref ?? null,
    path: input.path ?? null,
    page,
    per_page: input.per_page ?? 20,
    next_page: hasNextPageLink(headers) ? page + 1 : null,
    items: requireArray(value, "commit list").map(mapListItem),
  };
}

/**
 * Build the `github_commits` tool. Reads public repositories anonymously (60 requests per hour per
 * IP); pass `token` for private repositories and 5,000 requests per hour. Requests go only to
 * `https://api.github.com`. Read-only: it never writes to GitHub.
 *
 * Throws `RangeError` at construction for a non-positive or fractional numeric option, or a blank
 * token or one with a control character. After construction every failure is a typed
 * `{ ok: false, error }` result, and the token is never echoed.
 */
export function createGithubCommitsTool(opts?: CreateGithubCommitsToolOptions): CustomTool {
  const { settings } = githubClientSettings(FACTORY, opts);
  const limits: Limits = {
    maxMessageChars: requirePositiveInteger(
      FACTORY,
      "maxMessageChars",
      opts?.maxMessageChars ?? 8000,
    ),
    maxFiles: requirePositiveInteger(FACTORY, "maxFiles", opts?.maxFiles ?? 100),
    maxPatchChars: requirePositiveInteger(FACTORY, "maxPatchChars", opts?.maxPatchChars ?? 4000),
  };
  return Tool.create({
    name: opts?.name ?? "github_commits",
    description: opts?.description ?? describe(limits),
    inputSchema,
    handler: async (input, ctx) => {
      const target = input.url === undefined ? fromFields(input) : fromUrl(input, input.url);
      if ("error" in target) return JSON.stringify({ ok: false, ...target });
      try {
        const result =
          target.mode === "read"
            ? await readCommit(settings, target, input.include_patch === true, limits, ctx?.signal)
            : await listCommits(settings, target, input, ctx?.signal);
        return JSON.stringify(result);
      } catch (err) {
        return failureResult(err, { repository: `${target.owner}/${target.repo}` });
      }
    },
  });
}
