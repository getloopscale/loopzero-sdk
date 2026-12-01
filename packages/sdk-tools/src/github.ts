/**
 * Subpath entry `loopzero-sdk-tools/github`: the read-only GitHub tools `github_read`,
 * `github_search`, `github_commits`, `github_actions` and `github_checks`. Shipped from its own
 * entry, like `github-link-preview`, so the root bundle's gzip budget is untouched.
 */

import type { CustomTool } from "loopzero-sdk";

import { type CreateGithubActionsToolOptions, createGithubActionsTool } from "./github-actions.js";
import { type CreateGithubChecksToolOptions, createGithubChecksTool } from "./github-checks.js";
import { type CreateGithubCommitsToolOptions, createGithubCommitsTool } from "./github-commits.js";
import { type CreateGithubReadToolOptions, createGithubReadTool } from "./github-read.js";
import { type CreateGithubSearchToolOptions, createGithubSearchTool } from "./github-search.js";
import type { GithubClientOptions } from "./internal/github-api.js";

export { type CreateGithubActionsToolOptions, createGithubActionsTool } from "./github-actions.js";
export {
  type CreateGithubChecksToolOptions,
  createGithubChecksTool,
  type GithubCheckState,
} from "./github-checks.js";
export { type CreateGithubCommitsToolOptions, createGithubCommitsTool } from "./github-commits.js";
export { type CreateGithubReadToolOptions, createGithubReadTool } from "./github-read.js";
export {
  type CreateGithubSearchToolOptions,
  createGithubSearchTool,
  type GithubSearchScope,
} from "./github-search.js";
export type { GithubClientOptions } from "./internal/github-api.js";

/** Per-tool options of {@link createGithubTools}, without the shared client options. */
type OwnOptions<T> = Omit<T, keyof GithubClientOptions>;

/**
 * Every GitHub tool with one shared configuration (token, timeout, fetch). Per-tool options such
 * as output bounds go under the tool's key.
 */
export function createGithubTools(
  opts?: GithubClientOptions & {
    read?: OwnOptions<CreateGithubReadToolOptions>;
    search?: OwnOptions<CreateGithubSearchToolOptions>;
    commits?: OwnOptions<CreateGithubCommitsToolOptions>;
    actions?: OwnOptions<CreateGithubActionsToolOptions>;
    checks?: OwnOptions<CreateGithubChecksToolOptions>;
  },
): CustomTool[] {
  const { read, search, commits, actions, checks, ...client } = opts ?? {};
  return [
    createGithubReadTool({ ...read, ...client }),
    createGithubSearchTool({ ...search, ...client }),
    createGithubCommitsTool({ ...commits, ...client }),
    createGithubActionsTool({ ...actions, ...client }),
    createGithubChecksTool({ ...checks, ...client }),
  ];
}
