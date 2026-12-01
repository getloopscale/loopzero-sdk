/**
 * `huggingface_read` — read one Hugging Face Hub model, dataset or Space: its metadata, its file
 * list and its card (the repository's `README.md`), each bounded.
 *
 * Endpoints: `GET /api/{models|datasets|spaces}/{repo_id}` and `.../revision/{revision}`, the paths
 * `huggingface_hub`'s `HfApi.model_info`, `dataset_info` and `space_info` build
 * (`src/huggingface_hub/hf_api.py`, commit c022930, read 2026-12-01); and the card from
 * `/{prefix}{repo_id}/raw/{revision}/README.md`. A renamed repository answers 307 with a relative
 * `Location` on huggingface.co (observed 2026-12-01 for `gpt2`), which the client follows.
 *
 * With `path`, it reads that one file instead, from `/{prefix}{repo_id}/raw/{revision}/{path}` (the
 * read-only half of what Hugging Face's MCP server offers as `hf_fs`). That endpoint serves a file
 * stored in Git LFS or Xet as its LFS pointer (observed 2026-12-01 for `gpt2`'s
 * `model.safetensors`), which is reported as `lfs_pointer` with its size, never as content.
 *
 * Return shape (always a JSON string):
 *   - with `path`: `{ ok: true, kind, id, revision, path, url, content, truncated, binary,
 *        lfs_pointer, lfs_size }`
 *   - `{ ok: true, kind, id, url, author, sha, last_modified, private, gated, likes, downloads?,
 *        tags, ..., files, files_total, card_data, card, card_truncated }`
 *   - `{ ok: false, error, ... }` with `invalid_arguments`, `not_found`, `unauthorized` (also what
 *     the Hub answers for a repository that does not exist), `forbidden`, `rate_limited`,
 *     `timeout` or another stable code.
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
  getText,
  requirePositiveInteger,
} from "./internal/fixed-origin-client.js";
import { encodeRepositoryPath } from "./internal/github-api.js";
import {
  apiCollection,
  HUGGINGFACE_ORIGIN,
  type HubRepoKind,
  type HuggingfaceClientOptions,
  huggingfaceClientSettings,
  isValidHubRepoId,
  webPrefix,
} from "./internal/huggingface-api.js";
import {
  count,
  isRecord,
  type JsonRecord,
  num,
  requireRecord,
  str,
  strings,
} from "./internal/json-fields.js";
import { isUsableRefName } from "./internal/ref-name.js";

const FACTORY = "createHuggingfaceReadTool";
const MAX_TAGS = 50;
const MAX_LINKED = 20;
const CARD_DATA_MAX_CHARS = 4000;

/** Options for {@link createHuggingfaceReadTool}; every one is optional. */
export interface CreateHuggingfaceReadToolOptions extends HuggingfaceClientOptions {
  /** Name exposed to the model. Default `huggingface_read`. */
  name?: string;
  /** Description exposed to the model. */
  description?: string;
  /** Longest card text returned, in code points. Default 8000. */
  maxCardChars?: number;
  /** Most file names returned. Default 100. */
  maxFiles?: number;
  /** Longest file text returned when `path` is given, in code points. Default 60000. */
  maxFileChars?: number;
}

const inputSchema = z.object({
  kind: z.enum(["model", "dataset", "space"]).describe("Repository kind."),
  id: z.string().min(1).max(200).describe("Repository id, e.g. google-bert/bert-base-uncased."),
  revision: z
    .string()
    .max(255)
    .optional()
    .describe("Branch, tag or commit; default is the main revision."),
  include_card: z.boolean().optional().describe("Fetch the README card text (default true)."),
  path: z
    .string()
    .max(1024)
    .optional()
    .describe("Read this one file of the repository instead, e.g. config.json."),
});

type ReadInput = z.infer<typeof inputSchema>;

interface Limits {
  maxCardChars: number;
  maxFiles: number;
  maxFileChars: number;
}

function describe(limits: Limits): string {
  return (
    "Read one Hugging Face Hub repository. kind is 'model', 'dataset' or 'space'; id is " +
    "'namespace/name' (as returned by huggingface_search); revision is optional. Returns { ok, kind, " +
    "id, url, author, sha, last_modified, likes, downloads, tags, files (at most " +
    `${limits.maxFiles} names), files_total, card_data, card, card_truncated } where card is the ` +
    `README text without its YAML header, cut at ${limits.maxCardChars} characters (include_card: ` +
    "false skips it); models add pipeline_tag and library_name, Spaces add sdk, runtime_stage and " +
    "host. With path (a file name from files), returns that file's text instead as { ok, path, " +
    `content, truncated, binary, lfs_pointer, lfs_size }, cut at ${limits.maxFileChars} characters; ` +
    "a weight or other large file kept in LFS returns lfs_pointer: true and its size, no content. " +
    "Failures are { ok: false, error } with error not_found, unauthorized (the Hub's answer " +
    "both for a repository that needs a token and for one that does not exist), forbidden (gated), " +
    "rate_limited (with reset_at and retry_after_seconds), invalid_arguments, timeout or another " +
    "stable code."
  );
}

function stripFrontMatter(text: string): string {
  const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(text);
  return match === null ? text : text.slice(match[0].length).replace(/^\s+/, "");
}

async function readCard(
  settings: FixedOriginClientSettings,
  input: ReadInput,
  revision: string,
  limits: Limits,
  signal: AbortSignal | undefined,
) {
  const path = `/${webPrefix(input.kind)}${input.id}/raw/${encodeURIComponent(revision)}/README.md`;
  try {
    const { text } = await getText(settings, path, { accept: "text/plain", signal });
    const card = cutText(stripFrontMatter(text), limits.maxCardChars);
    return { card: card.text, card_truncated: card.truncated };
  } catch (err) {
    if (err instanceof ApiRequestFailure && err.code === "not_found")
      return { card: null, card_truncated: false };
    throw err;
  }
}

function boundedCardData(value: unknown) {
  if (!isRecord(value)) return { card_data: null };
  const serialized = JSON.stringify(value);
  return serialized.length <= CARD_DATA_MAX_CHARS
    ? { card_data: value }
    : {
        card_data: null,
        card_data_omitted: `card metadata is ${serialized.length} characters, over ${CARD_DATA_MAX_CHARS}`,
      };
}

function kindFields(kind: HubRepoKind, info: JsonRecord) {
  if (kind === "model") {
    return {
      downloads: num(info.downloads),
      pipeline_tag: str(info.pipeline_tag),
      library_name: str(info.library_name),
    };
  }
  if (kind === "dataset") return { downloads: num(info.downloads) };
  const runtime = isRecord(info.runtime) ? info.runtime : {};
  const hardware = isRecord(runtime.hardware) ? str(runtime.hardware.current) : null;
  return {
    sdk: str(info.sdk),
    runtime_stage: str(runtime.stage),
    hardware,
    host: str(info.host),
    models: strings(info.models, MAX_LINKED),
  };
}

function infoFields(input: ReadInput, info: JsonRecord, limits: Limits) {
  const answered = str(info.id);
  const id = answered !== null && isValidHubRepoId(answered) ? answered : input.id;
  const files = Array.isArray(info.siblings)
    ? info.siblings.map((s) => (isRecord(s) ? str(s.rfilename) : null)).filter((f) => f !== null)
    : [];
  return {
    ok: true,
    kind: input.kind,
    id,
    url: `${HUGGINGFACE_ORIGIN}/${webPrefix(input.kind)}${id}`,
    revision: input.revision ?? null,
    author: str(info.author),
    sha: str(info.sha),
    last_modified: str(info.lastModified),
    created_at: str(info.createdAt),
    private: info.private === true,
    gated: str(info.gated) ?? false,
    disabled: info.disabled === true,
    likes: count(info.likes),
    tags: strings(info.tags, MAX_TAGS),
    ...kindFields(input.kind, info),
    files: files.slice(0, limits.maxFiles),
    files_total: files.length,
    ...boundedCardData(info.cardData),
  };
}

async function read(
  settings: FixedOriginClientSettings,
  input: ReadInput,
  limits: Limits,
  signal: AbortSignal | undefined,
) {
  const revisionPath =
    input.revision === undefined ? "" : `/revision/${encodeURIComponent(input.revision)}`;
  const { value } = await getJson(
    settings,
    `${apiCollection(input.kind)}/${input.id}${revisionPath}`,
    { signal },
  );
  const info = infoFields(input, requireRecord(value, "repository info"), limits);
  if (input.include_card === false) return info;
  // The card is read at the commit the metadata describes, under the canonical id the Hub
  // answered with (a renamed repository's old id redirected here).
  const cardRevision = input.revision ?? info.sha ?? "main";
  return {
    ...info,
    ...(await readCard(settings, { ...input, id: info.id }, cardRevision, limits, signal)),
  };
}

const LFS_POINTER_PREFIX = "version https://git-lfs.github.com/spec/v1\n";

function lfsSize(text: string): number | null {
  const match = /^size (\d+)$/m.exec(text);
  return match?.[1] === undefined ? null : Number(match[1]);
}

async function readFile(
  settings: FixedOriginClientSettings,
  input: ReadInput,
  encodedPath: string,
  limits: Limits,
  signal: AbortSignal | undefined,
) {
  const revision = input.revision ?? "main";
  const webPath = `/${webPrefix(input.kind)}${input.id}`;
  const { text } = await getText(
    settings,
    `${webPath}/raw/${encodeURIComponent(revision)}/${encodedPath}`,
    { accept: "text/plain", signal },
  );
  const base = {
    ok: true,
    kind: input.kind,
    id: input.id,
    revision,
    path: decodeURIComponent(encodedPath),
    url: `${HUGGINGFACE_ORIGIN}${webPath}/blob/${encodeURIComponent(revision)}/${encodedPath}`,
  };
  if (text.startsWith(LFS_POINTER_PREFIX)) {
    return {
      ...base,
      content: null,
      truncated: false,
      binary: false,
      lfs_pointer: true,
      lfs_size: lfsSize(text),
    };
  }
  if (text.includes("\u0000")) {
    return {
      ...base,
      content: null,
      truncated: false,
      binary: true,
      lfs_pointer: false,
      lfs_size: null,
    };
  }
  const content = cutText(text, limits.maxFileChars);
  return {
    ...base,
    content: content.text,
    truncated: content.truncated,
    binary: false,
    lfs_pointer: false,
    lfs_size: null,
  };
}

function invalidInput(input: ReadInput): string | undefined {
  if (!isValidHubRepoId(input.id))
    return "id must be name or namespace/name with letters, digits, '.', '_' or '-'";
  if (input.revision !== undefined && !isUsableRefName(input.revision))
    return "revision is not a usable branch, tag or commit name";
  if (input.path !== undefined) {
    const encoded = encodeRepositoryPath(input.path);
    if (encoded === undefined || encoded === "")
      return "path must name a file: no empty, '.' or '..' segment, no control character";
    if (input.include_card !== undefined)
      return "include_card applies to a repository read, not to path";
  }
  return undefined;
}

/**
 * Build the `huggingface_read` tool. `createHuggingfaceReadTool()` reads public repositories
 * anonymously; pass `token` for private or gated repositories the token can read and for a higher
 * rate limit. Requests go only to `https://huggingface.co`; a redirect is followed only on that
 * origin.
 *
 * Throws `RangeError` at construction for a non-positive or fractional numeric option, or a blank
 * token or one with a control character. After construction every failure is a typed result. A
 * missing card (`README.md` answers 404) is not a failure: `card` is `null`.
 */
export function createHuggingfaceReadTool(opts?: CreateHuggingfaceReadToolOptions): CustomTool {
  const settings = huggingfaceClientSettings(FACTORY, opts);
  const limits: Limits = {
    maxCardChars: requirePositiveInteger(FACTORY, "maxCardChars", opts?.maxCardChars ?? 8000),
    maxFiles: requirePositiveInteger(FACTORY, "maxFiles", opts?.maxFiles ?? 100),
    maxFileChars: requirePositiveInteger(FACTORY, "maxFileChars", opts?.maxFileChars ?? 60_000),
  };
  return Tool.create({
    name: opts?.name ?? "huggingface_read",
    description: opts?.description ?? describe(limits),
    inputSchema,
    handler: async (input, ctx) => {
      const reason = invalidInput(input);
      if (reason !== undefined)
        return JSON.stringify({
          ok: false,
          error: "invalid_arguments",
          kind: input.kind,
          id: input.id,
          reason,
        });
      try {
        const encodedPath = input.path === undefined ? undefined : encodeRepositoryPath(input.path);
        return JSON.stringify(
          encodedPath === undefined
            ? await read(settings, input, limits, ctx?.signal)
            : await readFile(settings, input, encodedPath, limits, ctx?.signal),
        );
      } catch (err) {
        return failureResult(err, { kind: input.kind, id: input.id });
      }
    },
  });
}
