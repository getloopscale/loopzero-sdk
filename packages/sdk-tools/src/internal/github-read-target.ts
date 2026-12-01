/**
 * Turn the `github_read` input into one validated target: repository contents at a ref, or an
 * issue / pull request by number. The input is either a github.com URL or the explicit fields
 * (`repository` plus `path`/`ref` or `number`), never a mix.
 */

import {
  encodeRepositoryPath,
  type GithubRepository,
  isValidRepositoryName,
  parseRepository,
} from "./github-api.js";
import { isUsableRefName } from "./ref-name.js";

/** Repository contents (a file, a directory, a symlink or a submodule) at an optional ref. */
export interface GithubContentsTarget extends GithubRepository {
  kind: "contents";
  /** Percent-encoded path, `""` for the root. */
  encodedPath: string;
  ref: string | undefined;
}

/** An issue or a pull request; GitHub's issues endpoint answers for both. */
export interface GithubItemTarget extends GithubRepository {
  kind: "item";
  number: number;
}

export type GithubReadTarget = GithubContentsTarget | GithubItemTarget;

/** The `github_read` input fields this module reads. */
export interface GithubReadLocator {
  url?: string | undefined;
  repository?: string | undefined;
  number?: number | undefined;
  path?: string | undefined;
  ref?: string | undefined;
}

/** Why a locator could not become a target; mapped to `invalid_arguments` / `unsupported_url`. */
export type TargetProblem = { error: "invalid_arguments" | "unsupported_url"; reason: string };

const GITHUB_HOSTS = new Set(["github.com", "www.github.com"]);
const NUMBER_PATTERN = /^[1-9][0-9]{0,9}$/;

function contents(
  repository: GithubRepository,
  path: string,
  ref: string | undefined,
): GithubContentsTarget | TargetProblem {
  const encodedPath = encodeRepositoryPath(path);
  if (encodedPath === undefined) {
    return {
      error: "invalid_arguments",
      reason: "path has an empty, '.' or '..' segment or a control character",
    };
  }
  if (ref !== undefined && !isUsableRefName(ref)) {
    return { error: "invalid_arguments", reason: "ref is not a usable branch, tag or commit name" };
  }
  return { kind: "contents", ...repository, encodedPath, ref };
}

function parseGithubUrl(raw: string): URL | undefined {
  try {
    const url = new URL(raw);
    const plain =
      url.protocol === "https:" && url.username === "" && url.password === "" && url.port === "";
    return plain && GITHUB_HOSTS.has(url.hostname) ? url : undefined;
  } catch {
    return undefined;
  }
}

function segmentsOf(url: URL): string[] | undefined {
  try {
    const segments = url.pathname.split("/").slice(1).map(decodeURIComponent);
    if (segments.at(-1) === "") segments.pop();
    return segments;
  } catch {
    return undefined;
  }
}

/**
 * The decoded path segments of a plain `https://github.com/...` URL (no credentials, no port), or
 * `undefined` for anything else. Shared by the GitHub tools that accept a web URL.
 */
export function githubWebSegments(raw: string): string[] | undefined {
  const parsed = parseGithubUrl(raw);
  return parsed === undefined ? undefined : segmentsOf(parsed);
}

const UNSUPPORTED_URL: TargetProblem = {
  error: "unsupported_url",
  reason:
    "expected https://github.com/<owner>/<repo>, .../tree/<ref>/<path>, .../blob/<ref>/<path>, .../issues/<n> or .../pull/<n>",
};

function targetFromSegments(segments: string[]): GithubReadTarget | TargetProblem {
  const [owner = "", repo = "", section, first, ...rest] = segments;
  if (!isValidRepositoryName(owner, repo)) return UNSUPPORTED_URL;
  const repository = { owner, repo };
  if (section === undefined) return contents(repository, "", undefined);
  if ((section === "issues" || section === "pull") && first !== undefined && rest.length === 0) {
    return NUMBER_PATTERN.test(first)
      ? { kind: "item", ...repository, number: Number(first) }
      : UNSUPPORTED_URL;
  }
  if ((section === "tree" || section === "blob") && first !== undefined) {
    return contents(repository, rest.join("/"), first);
  }
  return UNSUPPORTED_URL;
}

function fromUrl(locator: GithubReadLocator, url: string): GithubReadTarget | TargetProblem {
  const others = [locator.repository, locator.number, locator.path, locator.ref];
  if (others.some((value) => value !== undefined)) {
    return {
      error: "invalid_arguments",
      reason: "pass either url, or repository with path/ref/number; not both",
    };
  }
  const parsed = parseGithubUrl(url);
  const segments = parsed === undefined ? undefined : segmentsOf(parsed);
  return segments === undefined ? UNSUPPORTED_URL : targetFromSegments(segments);
}

/**
 * The `repository` field of a GitHub tool's fields-form input (`owner/repo`), or the problem that
 * says it is missing or malformed. Shared by every GitHub tool that takes a URL or the fields.
 */
export function repositoryFromField(
  repository: string | undefined,
): GithubRepository | TargetProblem {
  if (repository === undefined) {
    return { error: "invalid_arguments", reason: "repository (owner/repo) or url is required" };
  }
  const parsed = parseRepository(repository);
  if (parsed === undefined) {
    return { error: "invalid_arguments", reason: "repository must be owner/repo" };
  }
  return parsed;
}

function fromFields(locator: GithubReadLocator): GithubReadTarget | TargetProblem {
  const repository = repositoryFromField(locator.repository);
  if ("error" in repository) return repository;
  if (locator.number === undefined) return contents(repository, locator.path ?? "", locator.ref);
  if (locator.path !== undefined || locator.ref !== undefined) {
    return {
      error: "invalid_arguments",
      reason: "number reads an issue or pull request; it takes no path or ref",
    };
  }
  return { kind: "item", ...repository, number: locator.number };
}

/** Resolve the model's input to one target or a typed problem. */
export function resolveGithubReadTarget(
  locator: GithubReadLocator,
): GithubReadTarget | TargetProblem {
  return locator.url === undefined ? fromFields(locator) : fromUrl(locator, locator.url);
}
