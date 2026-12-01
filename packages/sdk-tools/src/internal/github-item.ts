/**
 * Read an issue or a pull request with its comments (docs.github.com REST API 2022-11-28, read
 * 2026-12-01):
 *
 * - `GET /repos/{o}/{r}/issues/{n}` answers for both; a pull request carries a `pull_request` key.
 * - `GET /repos/{o}/{r}/pulls/{n}` adds merge state, branches and diff size for a pull request.
 * - `GET /repos/{o}/{r}/issues/{n}/comments` lists the conversation, ascending by id.
 * - `GET /repos/{o}/{r}/pulls/{n}/comments` lists review comments on the diff, ascending by id.
 *
 * A comment list is requested only when the item reports at least one comment of that kind, so an
 * issue with no comments costs one request and a pull request with none costs two.
 */

import { cutText, type FixedOriginClientSettings, getJson } from "./fixed-origin-client.js";
import type { GithubItemTarget } from "./github-read-target.js";
import {
  count,
  isRecord,
  type JsonRecord,
  names,
  requireArray,
  requireRecord,
  str,
} from "./json-fields.js";

/** Output bounds for issue and pull request reads. */
export interface GithubItemLimits {
  maxBodyChars: number;
  maxCommentChars: number;
  commentsPerPage: number;
}

function login(user: unknown): string | null {
  return isRecord(user) ? str(user.login) : null;
}

function mapComment(raw: unknown, limits: GithubItemLimits) {
  const comment = requireRecord(raw, "comment");
  const body = cutText(comment.body, limits.maxCommentChars);
  return {
    author: login(comment.user),
    author_association: str(comment.author_association),
    created_at: str(comment.created_at),
    url: str(comment.html_url),
    body: body.text,
    body_truncated: body.truncated,
  };
}

function mapReviewComment(raw: unknown, limits: GithubItemLimits) {
  const comment = requireRecord(raw, "review comment");
  return {
    ...mapComment(comment, limits),
    path: str(comment.path),
    line: typeof comment.line === "number" ? comment.line : null,
  };
}

interface Paging {
  page: number;
  perPage: number;
}

function nextPage(total: number, paging: Paging): number | null {
  return paging.page * paging.perPage < total ? paging.page + 1 : null;
}

async function listComments(
  settings: FixedOriginClientSettings,
  url: string,
  total: number,
  paging: Paging,
  signal: AbortSignal | undefined,
): Promise<unknown[]> {
  if (total === 0 || (paging.page - 1) * paging.perPage >= total) return [];
  const query = `?per_page=${paging.perPage}&page=${paging.page}`;
  const { value } = await getJson(settings, `${url}${query}`, { signal });
  return requireArray(value, "comment list");
}

async function pullRequestDetail(
  settings: FixedOriginClientSettings,
  pullPath: string,
  paging: Paging,
  limits: GithubItemLimits,
  signal: AbortSignal | undefined,
) {
  const { value } = await getJson(settings, pullPath, { signal });
  const pull = requireRecord(value, "pull request");
  const total = count(pull.review_comments);
  const reviews = await listComments(settings, `${pullPath}/comments`, total, paging, signal);
  return {
    merged: pull.merged === true,
    merged_at: str(pull.merged_at),
    draft: pull.draft === true,
    head: isRecord(pull.head) ? str(pull.head.ref) : null,
    base: isRecord(pull.base) ? str(pull.base.ref) : null,
    commits: count(pull.commits),
    additions: count(pull.additions),
    deletions: count(pull.deletions),
    changed_files: count(pull.changed_files),
    review_comments_total: total,
    review_comments: reviews.map((raw) => mapReviewComment(raw, limits)),
    review_comments_next_page: nextPage(total, paging),
  };
}

/** Read one issue or pull request and one page of its comments. */
export async function readGithubItem(
  settings: FixedOriginClientSettings,
  target: GithubItemTarget,
  commentsPage: number,
  limits: GithubItemLimits,
  signal: AbortSignal | undefined,
): Promise<JsonRecord> {
  const repo = `/repos/${target.owner}/${target.repo}`;
  const issuePath = `${repo}/issues/${target.number}`;
  const { value } = await getJson(settings, issuePath, { signal });
  const issue = requireRecord(value, "issue");
  const paging = { page: commentsPage, perPage: limits.commentsPerPage };
  const total = count(issue.comments);
  const comments = await listComments(settings, `${issuePath}/comments`, total, paging, signal);
  const isPull = isRecord(issue.pull_request);
  const body = cutText(issue.body, limits.maxBodyChars);
  return {
    ok: true,
    kind: isPull ? "pull_request" : "issue",
    repository: `${target.owner}/${target.repo}`,
    number: typeof issue.number === "number" ? issue.number : target.number,
    url: str(issue.html_url),
    title: str(issue.title),
    state: str(issue.state),
    state_reason: str(issue.state_reason),
    author: login(issue.user),
    labels: names(issue.labels),
    created_at: str(issue.created_at),
    updated_at: str(issue.updated_at),
    closed_at: str(issue.closed_at),
    body: body.text,
    body_truncated: body.truncated,
    comments_total: total,
    comments_page: commentsPage,
    comments: comments.map((raw) => mapComment(raw, limits)),
    comments_next_page: nextPage(total, paging),
    ...(isPull
      ? {
          pull_request: await pullRequestDetail(
            settings,
            `${repo}/pulls/${target.number}`,
            paging,
            limits,
            signal,
          ),
        }
      : {}),
  };
}
