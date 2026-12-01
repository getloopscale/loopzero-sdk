/**
 * Subpath entry `loopzero-sdk-tools/github`: the `github_read` and `github_search` tools. Shipped
 * from its own entry, like `github-link-preview`, so the root bundle's gzip budget is untouched.
 */

import type { CustomTool } from "loopzero-sdk";

import { type CreateGithubReadToolOptions, createGithubReadTool } from "./github-read.js";
import { type CreateGithubSearchToolOptions, createGithubSearchTool } from "./github-search.js";
import type { GithubClientOptions } from "./internal/github-api.js";

export { type CreateGithubReadToolOptions, createGithubReadTool } from "./github-read.js";
export {
  type CreateGithubSearchToolOptions,
  createGithubSearchTool,
  type GithubSearchScope,
} from "./github-search.js";
export type { GithubClientOptions } from "./internal/github-api.js";

/**
 * Both GitHub tools with one shared configuration (token, timeout, fetch). Per-tool options such
 * as output bounds go to the individual factories.
 */
export function createGithubTools(
  opts?: GithubClientOptions & {
    read?: Omit<CreateGithubReadToolOptions, keyof GithubClientOptions>;
    search?: Omit<CreateGithubSearchToolOptions, keyof GithubClientOptions>;
  },
): CustomTool[] {
  const { read, search, ...client } = opts ?? {};
  return [
    createGithubReadTool({ ...read, ...client }),
    createGithubSearchTool({ ...search, ...client }),
  ];
}
