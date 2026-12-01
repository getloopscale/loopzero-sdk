/**
 * `github_read` — read a file or directory of a GitHub repository at a ref, or an issue or pull
 * request with one page of its comments.
 *
 * Parity target: OpenClaw's `github_read` (`extensions/github/index.ts`, commit e255cb7, read
 * 2026-12-01), which reads issue, pull request, commit and Actions-job URLs through its gateway.
 * This tool calls the REST API directly, adds repository contents, and takes either a github.com
 * URL or explicit fields.
 *
 * Return shape (always a JSON string):
 *   - `{ ok: true, kind: "file", repository, path, ref, sha, size, html_url, binary, content, truncated }`
 *   - `{ ok: true, kind: "directory", repository, path, ref, entries, total_entries, truncated }`
 *   - `{ ok: true, kind: "symlink" | "submodule", ... }`
 *   - `{ ok: true, kind: "issue" | "pull_request", repository, number, url, title, state, author,
 *        labels, body, comments, comments_total, comments_next_page, pull_request? }`
 *   - `{ ok: false, error, ... }` with `error` one of `invalid_arguments`, `unsupported_url`,
 *     `not_found`, `gone`, `unauthorized`, `forbidden`, `rate_limited`, `validation_failed`,
 *     `redirect_blocked`, `upstream_error`, `timeout`, `aborted`, `fetch_failed`,
 *     `invalid_response`, `too_large`.
 */

import type { CustomTool } from "loopzero-sdk";

import { Tool } from "loopzero-sdk";
import { z } from "zod";

import { failureResult, requirePositiveInteger } from "./internal/fixed-origin-client.js";
import { type GithubClientOptions, githubClientSettings } from "./internal/github-api.js";
import { type GithubContentsLimits, readGithubContents } from "./internal/github-contents.js";
import { type GithubItemLimits, readGithubItem } from "./internal/github-item.js";
import { resolveGithubReadTarget } from "./internal/github-read-target.js";

const FACTORY = "createGithubReadTool";

/** Options for {@link createGithubReadTool}; every one is optional. */
export interface CreateGithubReadToolOptions extends GithubClientOptions {
  /** Name exposed to the model. Default `github_read`. */
  name?: string;
  /** Description exposed to the model. */
  description?: string;
  /** Longest file text returned, in code points. Default 60000. */
  maxFileChars?: number;
  /** Most directory entries returned. Default 200. */
  maxDirectoryEntries?: number;
  /** Longest issue or pull request body returned, in code points. Default 20000. */
  maxBodyChars?: number;
  /** Longest single comment returned, in code points. Default 4000. */
  maxCommentChars?: number;
  /** Comments per page, for both conversation and review comments (1 to 100). Default 30. */
  commentsPerPage?: number;
}

function describe(items: GithubItemLimits, contents: GithubContentsLimits): string {
  return (
    "Read from GitHub: a file or directory of a repository at a branch, tag or commit, or an issue or " +
    "pull request with its comments. Pass url (https://github.com/<owner>/<repo>, .../tree/<ref>/<path>, " +
    ".../blob/<ref>/<path>, .../issues/<n> or .../pull/<n>), or repository (owner/repo) with path and " +
    "optional ref, or repository with number. A file returns { ok, kind: 'file', content, truncated, " +
    `binary } with text cut at ${contents.maxFileChars} characters; files over 1 MB are refused as ` +
    `too_large. A directory returns at most ${contents.maxDirectoryEntries} entries. An issue or pull ` +
    `request returns title, state, labels, body (cut at ${items.maxBodyChars} characters) and one page ` +
    `of up to ${items.commentsPerPage} comments, each cut at ${items.maxCommentChars} characters ` +
    "(comments_page from 1 to 100, comments_next_page); a pull request adds merge state, branches, diff " +
    "size and review comments. Failures are { ok: false, error } with error not_found, unauthorized, " +
    "forbidden, rate_limited (with reset_at and retry_after_seconds), invalid_arguments, " +
    "unsupported_url, too_large, timeout or another stable code."
  );
}

function itemLimits(opts: CreateGithubReadToolOptions | undefined): GithubItemLimits {
  const perPage = requirePositiveInteger(FACTORY, "commentsPerPage", opts?.commentsPerPage ?? 30);
  if (perPage > 100)
    throw new RangeError(`${FACTORY}: commentsPerPage must be at most 100, got ${perPage}`);
  return {
    maxBodyChars: requirePositiveInteger(FACTORY, "maxBodyChars", opts?.maxBodyChars ?? 20_000),
    maxCommentChars: requirePositiveInteger(
      FACTORY,
      "maxCommentChars",
      opts?.maxCommentChars ?? 4000,
    ),
    commentsPerPage: perPage,
  };
}

function contentsLimits(opts: CreateGithubReadToolOptions | undefined): GithubContentsLimits {
  return {
    maxFileChars: requirePositiveInteger(FACTORY, "maxFileChars", opts?.maxFileChars ?? 60_000),
    maxDirectoryEntries: requirePositiveInteger(
      FACTORY,
      "maxDirectoryEntries",
      opts?.maxDirectoryEntries ?? 200,
    ),
  };
}

const inputSchema = z.object({
  url: z
    .string()
    .min(1)
    .max(2048)
    .optional()
    .describe("A github.com repository, tree, blob, issue or pull URL."),
  repository: z
    .string()
    .min(3)
    .max(140)
    .optional()
    .describe("Repository as owner/repo (when no url)."),
  path: z
    .string()
    .max(1024)
    .optional()
    .describe("File or directory path in the repository; omit for the root."),
  ref: z
    .string()
    .max(255)
    .optional()
    .describe("Branch, tag or commit SHA; default is the repository's default branch."),
  number: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Issue or pull request number (with repository)."),
  comments_page: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe("Page of comments to return, from 1 (default 1)."),
});

/**
 * Build the `github_read` tool. `createGithubReadTool()` reads public data anonymously (GitHub
 * allows 60 such requests per hour per IP); pass `token` to read private repositories the token can
 * see and to raise the limit to 5,000 per hour.
 *
 * Requests go only to `https://api.github.com`, built from validated parts of the input; a redirect
 * is followed only while it stays on that origin. Every response is capped at `maxResponseBytes`
 * and every returned text at its own `max*Chars` bound.
 *
 * Throws `RangeError` at construction for a non-positive or fractional numeric option, a
 * `commentsPerPage` above 100, or a blank token or one with a control character. After
 * construction every failure is a typed `{ ok: false, error }` result. The token is never echoed.
 *
 * A `blob` or `tree` URL whose ref contains a slash cannot be split from its path; pass
 * `repository`, `ref` and `path` separately for such a ref.
 */
export function createGithubReadTool(opts?: CreateGithubReadToolOptions): CustomTool {
  const { settings } = githubClientSettings(FACTORY, opts);
  const forItems = itemLimits(opts);
  const forContents = contentsLimits(opts);

  return Tool.create({
    name: opts?.name ?? "github_read",
    description: opts?.description ?? describe(forItems, forContents),
    inputSchema,
    handler: async (input, ctx) => {
      const target = resolveGithubReadTarget(input);
      if ("error" in target) return JSON.stringify({ ok: false, ...target });
      const signal = ctx?.signal;
      try {
        const result =
          target.kind === "contents"
            ? await readGithubContents(settings, target, forContents, signal)
            : await readGithubItem(settings, target, input.comments_page ?? 1, forItems, signal);
        return JSON.stringify(result);
      } catch (err) {
        return failureResult(err, { repository: `${target.owner}/${target.repo}` });
      }
    },
  });
}
