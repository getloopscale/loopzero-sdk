/**
 * Read repository contents through `GET /repos/{owner}/{repo}/contents/{path}` ("Get repository
 * content", docs.github.com REST API 2022-11-28, read 2026-12-01). A directory answers as an array
 * (at most 1,000 entries), a file as an object whose `content` is base64 when the file is 1 MB or
 * smaller; between 1 MB and 100 MB `content` is `""` with `encoding: "none"`, and that case is
 * reported as `too_large` instead of silently returning nothing.
 */

import {
  ApiRequestFailure,
  cutText,
  type FixedOriginClientSettings,
  getJson,
} from "./fixed-origin-client.js";
import type { GithubContentsTarget } from "./github-read-target.js";
import { isRecord, type JsonRecord, num, str } from "./json-fields.js";

/** Output bounds for contents reads. */
export interface GithubContentsLimits {
  maxFileChars: number;
  maxDirectoryEntries: number;
}

const BINARY_SNIFF_BYTES = 8000;
const CONTENTS_API_FILE_LIMIT = 1_000_000;

type Json = JsonRecord;

function repositoryName(target: GithubContentsTarget): string {
  return `${target.owner}/${target.repo}`;
}

function directoryResult(
  target: GithubContentsTarget,
  entries: unknown[],
  limits: GithubContentsLimits,
) {
  const shown = entries.slice(0, limits.maxDirectoryEntries).map((entry) => {
    if (!isRecord(entry) || typeof entry.name !== "string") {
      throw new ApiRequestFailure("invalid_response", { reason: "directory entry without a name" });
    }
    return {
      name: entry.name,
      path: str(entry.path),
      type: str(entry.type),
      size: num(entry.size),
    };
  });
  return {
    ok: true,
    kind: "directory",
    repository: repositoryName(target),
    path: decodeURIComponent(target.encodedPath),
    ref: target.ref ?? null,
    entries: shown,
    total_entries: entries.length,
    truncated: entries.length > shown.length,
  };
}

function decodeFile(body: Json, limits: GithubContentsLimits) {
  const size = num(body.size);
  if (body.encoding === "none" || (body.content === "" && (size ?? 0) > 0)) {
    throw new ApiRequestFailure("too_large", {
      size: size ?? -1,
      limit: CONTENTS_API_FILE_LIMIT,
      reason: "the contents API returns file text only for files of 1 MB or less",
    });
  }
  if (body.encoding !== "base64" || typeof body.content !== "string") {
    throw new ApiRequestFailure("invalid_response", { reason: "file without base64 content" });
  }
  const bytes = Buffer.from(body.content, "base64");
  if (bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0)) {
    return { binary: true, content: null, truncated: false };
  }
  const { text, truncated } = cutText(bytes.toString("utf8"), limits.maxFileChars);
  return { binary: false, content: text, truncated };
}

function entryResult(target: GithubContentsTarget, body: Json, limits: GithubContentsLimits) {
  const common = {
    ok: true,
    repository: repositoryName(target),
    path: str(body.path) ?? decodeURIComponent(target.encodedPath),
    ref: target.ref ?? null,
    sha: str(body.sha),
    size: num(body.size),
    html_url: str(body.html_url),
  };
  if (body.type === "file") return { ...common, kind: "file", ...decodeFile(body, limits) };
  if (body.type === "symlink") return { ...common, kind: "symlink", target: str(body.target) };
  if (body.type === "submodule") {
    return { ...common, kind: "submodule", submodule_git_url: str(body.submodule_git_url) };
  }
  throw new ApiRequestFailure("invalid_response", { reason: "unknown content type" });
}

/** Read a file or a directory; every failure is an {@link ApiRequestFailure}. */
export async function readGithubContents(
  settings: FixedOriginClientSettings,
  target: GithubContentsTarget,
  limits: GithubContentsLimits,
  signal: AbortSignal | undefined,
): Promise<Json> {
  const query = target.ref === undefined ? "" : `?ref=${encodeURIComponent(target.ref)}`;
  const suffix = target.encodedPath === "" ? "" : `/${target.encodedPath}`;
  const path = `/repos/${target.owner}/${target.repo}/contents${suffix}${query}`;
  const { value } = await getJson(settings, path, { signal });
  if (Array.isArray(value)) return directoryResult(target, value, limits);
  if (isRecord(value)) return entryResult(target, value, limits);
  throw new ApiRequestFailure("invalid_response", {
    reason: "contents answer is neither array nor object",
  });
}
