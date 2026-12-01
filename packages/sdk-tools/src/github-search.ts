/**
 * `github_search` — search GitHub code, issues and pull requests, or repositories.
 *
 * Parity target: OpenClaw's `github_search` (`extensions/github/index.ts` and `src/search.ts`,
 * commit e255cb7, read 2026-12-01), which searches issues or pull requests of one public
 * repository. This tool adds code and repository search and accepts GitHub's search qualifiers.
 *
 * Endpoints (docs.github.com "Search" REST API 2022-11-28, read 2026-12-01): `GET /search/code`
 * (authentication required, 10 requests per minute), `GET /search/issues` and
 * `GET /search/repositories` (10 per minute anonymous, 30 authenticated). Each search reaches at
 * most 1,000 results. Code search runs on the default branch only and on files under 384 KB.
 *
 * Return shape (always a JSON string):
 *   - `{ ok: true, scope, query, total_count, incomplete_results, page, per_page, next_page, items }`
 *   - `{ ok: false, error, ... }` with the codes of `github_read` plus `token_required` (code search
 *     without a token, refused before any request).
 */

import type { CustomTool } from "loopzero-sdk";

import { Tool } from "loopzero-sdk";
import { z } from "zod";

import {
  cutText,
  type FixedOriginClientSettings,
  failureResult,
  getJson,
} from "./internal/fixed-origin-client.js";
import {
  type GithubClientOptions,
  githubClientSettings,
  parseRepository,
} from "./internal/github-api.js";
import {
  count,
  isRecord,
  type JsonRecord,
  names,
  num,
  requireArray,
  requireRecord,
  str,
  strings,
} from "./internal/json-fields.js";

/** What `github_search` searches. */
export type GithubSearchScope = "code" | "issues" | "repositories";

/** Options for {@link createGithubSearchTool}; every one is optional. */
export interface CreateGithubSearchToolOptions extends GithubClientOptions {
  /** Name exposed to the model. Default `github_search`. */
  name?: string;
  /** Description exposed to the model. */
  description?: string;
}

const RESULT_LIMIT = 1000;
const DEFAULT_PER_PAGE = 10;
const MAX_PER_PAGE = 30;
const SNIPPET_CHARS = 300;
const FRAGMENTS_PER_FILE = 3;
const TEXT_MATCH_MEDIA_TYPE = "application/vnd.github.text-match+json";

const DESCRIPTION =
  "Search GitHub. scope 'code' finds files by content or path (needs a configured token; default " +
  "branch only), 'issues' finds issues and pull requests, 'repositories' finds repositories. query " +
  "takes GitHub search syntax including qualifiers (is:open, is:pr, label:bug, language:ts, path:src, " +
  "in:name, stars:>100). Set repository (owner/repo) to search inside one repository. per_page 1 to " +
  `${MAX_PER_PAGE} (default ${DEFAULT_PER_PAGE}); page from 1, and GitHub returns at most ${RESULT_LIMIT} ` +
  "results per search. Returns { ok, scope, total_count, incomplete_results, page, next_page, items } " +
  "where code items have repository, path, url and matching fragments, issue items have repository, " +
  "number, kind, title, state, author and url, and repository items have full_name, description, " +
  "stars, language and url. Failures are { ok: false, error } with error token_required, " +
  "validation_failed (bad query, with GitHub's message), rate_limited (with reset_at and " +
  "retry_after_seconds), unauthorized, forbidden, timeout or another stable code.";

const inputSchema = z.object({
  scope: z.enum(["code", "issues", "repositories"]).describe("What to search."),
  query: z.string().min(1).max(256).describe("Search terms, with optional GitHub qualifiers."),
  repository: z.string().min(3).max(140).optional().describe("Limit the search to owner/repo."),
  page: z.number().int().min(1).max(100).optional().describe("Result page, from 1 (default 1)."),
  per_page: z
    .number()
    .int()
    .min(1)
    .max(MAX_PER_PAGE)
    .optional()
    .describe(`Results per page (default ${DEFAULT_PER_PAGE}).`),
});

type SearchInput = z.infer<typeof inputSchema>;

function fragmentsOf(item: JsonRecord): string[] {
  if (!Array.isArray(item.text_matches)) return [];
  return item.text_matches
    .slice(0, FRAGMENTS_PER_FILE)
    .map((match) => (isRecord(match) ? cutText(match.fragment, SNIPPET_CHARS).text : ""))
    .filter((fragment) => fragment !== "");
}

function codeItem(item: JsonRecord) {
  return {
    repository: isRecord(item.repository) ? str(item.repository.full_name) : null,
    path: str(item.path),
    name: str(item.name),
    sha: str(item.sha),
    url: str(item.html_url),
    fragments: fragmentsOf(item),
  };
}

function repositoryOfIssue(item: JsonRecord): string | null {
  const api = str(item.repository_url);
  return api === null ? null : api.split("/").slice(-2).join("/");
}

function issueItem(item: JsonRecord) {
  return {
    repository: repositoryOfIssue(item),
    number: num(item.number),
    kind: isRecord(item.pull_request) ? "pull_request" : "issue",
    title: cutText(item.title, SNIPPET_CHARS).text,
    state: str(item.state),
    author: isRecord(item.user) ? str(item.user.login) : null,
    labels: names(item.labels),
    comments: count(item.comments),
    updated_at: str(item.updated_at),
    url: str(item.html_url),
  };
}

function repositoryItem(item: JsonRecord) {
  return {
    full_name: str(item.full_name),
    description: cutText(item.description, SNIPPET_CHARS).text,
    stars: count(item.stargazers_count),
    forks: count(item.forks_count),
    language: str(item.language),
    topics: strings(item.topics, 10),
    archived: item.archived === true,
    updated_at: str(item.pushed_at) ?? str(item.updated_at),
    url: str(item.html_url),
  };
}

const ITEM_MAPPERS: Readonly<Record<GithubSearchScope, (item: JsonRecord) => unknown>> = {
  code: codeItem,
  issues: issueItem,
  repositories: repositoryItem,
};

function effectiveQuery(input: SearchInput): string | { reason: string } {
  if (input.repository === undefined) return input.query.trim();
  const repository = parseRepository(input.repository);
  if (repository === undefined) return { reason: "repository must be owner/repo" };
  return `${input.query.trim()} repo:${repository.owner}/${repository.repo}`;
}

async function search(
  settings: FixedOriginClientSettings,
  input: SearchInput,
  query: string,
  signal: AbortSignal | undefined,
) {
  const page = input.page ?? 1;
  const perPage = input.per_page ?? DEFAULT_PER_PAGE;
  const params = new URLSearchParams({ q: query, per_page: String(perPage), page: String(page) });
  const accept = input.scope === "code" ? TEXT_MATCH_MEDIA_TYPE : undefined;
  const { value } = await getJson(settings, `/search/${input.scope}?${params}`, {
    signal,
    ...(accept ? { accept } : {}),
  });
  const body = requireRecord(value, "search answer");
  const items = requireArray(body.items, "search items").map((raw) =>
    ITEM_MAPPERS[input.scope](requireRecord(raw, "search item")),
  );
  const total = count(body.total_count);
  return {
    ok: true,
    scope: input.scope,
    query,
    total_count: total,
    incomplete_results: body.incomplete_results === true,
    page,
    per_page: perPage,
    next_page: page * perPage < Math.min(total, RESULT_LIMIT) ? page + 1 : null,
    items,
  };
}

/**
 * Build the `github_search` tool. Issue, pull request and repository search work anonymously;
 * code search needs `token` (GitHub answers 401 to it otherwise, so the tool refuses with
 * `token_required` before spending a request). The query is sent as GitHub search syntax, so the
 * model may use qualifiers; it reaches only `https://api.github.com/search/<scope>`.
 *
 * Throws `RangeError` at construction for a bad numeric option or token, like
 * {@link createGithubReadTool}. After construction every failure is a typed result.
 */
export function createGithubSearchTool(opts?: CreateGithubSearchToolOptions): CustomTool {
  const { settings, authenticated } = githubClientSettings("createGithubSearchTool", opts);
  return Tool.create({
    name: opts?.name ?? "github_search",
    description: opts?.description ?? DESCRIPTION,
    inputSchema,
    handler: async (input, ctx) => {
      if (input.scope === "code" && !authenticated) {
        return JSON.stringify({
          ok: false,
          error: "token_required",
          scope: "code",
          reason: "GitHub code search requires authentication; configure a token",
        });
      }
      const query = effectiveQuery(input);
      if (typeof query !== "string")
        return JSON.stringify({ ok: false, error: "invalid_arguments", ...query });
      try {
        return JSON.stringify(await search(settings, input, query, ctx?.signal));
      } catch (err) {
        return failureResult(err, { scope: input.scope, query });
      }
    },
  });
}
