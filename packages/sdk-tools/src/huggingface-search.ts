/**
 * `huggingface_search` — search the Hugging Face Hub for models, datasets or Spaces.
 *
 * Parity target: OpenClaw's optional Hub tools (`extensions/huggingface/openclaw.plugin.json`,
 * commit e255cb7, read 2026-12-01), which OpenClaw does not implement itself: it declares
 * Hugging Face's remote MCP server (`https://huggingface.co/mcp`, OAuth) and Hugging Face decides
 * the tools. This tool calls the Hub HTTP API directly, with an optional token.
 *
 * Endpoints: `GET /api/models`, `/api/datasets` and `/api/spaces` with the `search`, `author`,
 * `filter`, `sort` and `limit` parameters `huggingface_hub`'s `HfApi.list_models` sends
 * (`src/huggingface_hub/hf_api.py`, commit c022930, read 2026-12-01), plus `direction=-1`. They are
 * absent from the Hub OpenAPI document (`/.well-known/openapi.json`, read 2026-12-01), so the answer
 * shape comes from payloads recorded on 2026-12-01. An unknown `sort` answers 400
 * (`Invalid sort parameter`) and a next page is announced in a `Link: <...>; rel="next"` header,
 * both observed the same day.
 *
 * Return shape (always a JSON string):
 *   - `{ ok: true, kind, query, total_returned, has_more, items }`
 *   - `{ ok: false, error, ... }` with `invalid_arguments`, `validation_failed`, `rate_limited`
 *     (with `reset_at` and `retry_after_seconds`), `unauthorized`, `timeout` or another stable code.
 */

import type { CustomTool } from "loopzero-sdk";

import { Tool } from "loopzero-sdk";
import { z } from "zod";

import { failureResult, getJson } from "./internal/fixed-origin-client.js";
import {
  apiCollection,
  HUGGINGFACE_ORIGIN,
  type HubRepoKind,
  type HuggingfaceClientOptions,
  huggingfaceClientSettings,
  webPrefix,
} from "./internal/huggingface-api.js";
import {
  count,
  type JsonRecord,
  num,
  requireArray,
  requireRecord,
  str,
  strings,
} from "./internal/json-fields.js";

/** Options for {@link createHuggingfaceSearchTool}; every one is optional. */
export interface CreateHuggingfaceSearchToolOptions extends HuggingfaceClientOptions {
  /** Name exposed to the model. Default `huggingface_search`. */
  name?: string;
  /** Description exposed to the model. */
  description?: string;
}

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;
const TAGS_PER_ITEM = 20;

const SORT_FIELDS = {
  downloads: "downloads",
  likes: "likes",
  trending: "trendingScore",
  created: "createdAt",
  modified: "lastModified",
} as const;

const DESCRIPTION =
  "Search the Hugging Face Hub. kind is 'model', 'dataset' or 'space'. query matches repository " +
  "names; author limits to one user or organization; filter is a Hub tag such as 'text-generation', " +
  "'gguf', 'license:mit' or 'language:pt'; sort is downloads, likes, trending, created or modified " +
  `(always descending; default trending). limit 1 to ${MAX_LIMIT} (default ${DEFAULT_LIMIT}). Returns ` +
  "{ ok, kind, items, has_more } where each item has id, url, likes, downloads (models and datasets), " +
  "tags, pipeline_tag and library_name (models), sdk (Spaces) and dates. Read one result in full " +
  "with huggingface_read. Failures are { ok: false, error } with error validation_failed, " +
  "rate_limited (with reset_at and retry_after_seconds), unauthorized, timeout or another stable code.";

const inputSchema = z.object({
  kind: z.enum(["model", "dataset", "space"]).describe("What to search."),
  query: z.string().max(200).optional().describe("Text matched against repository names."),
  author: z
    .string()
    .max(96)
    .optional()
    .describe("User or organization that owns the repositories."),
  filter: z.string().max(100).optional().describe("A Hub tag to filter by, e.g. text-generation."),
  sort: z
    .enum(["downloads", "likes", "trending", "created", "modified"])
    .optional()
    .describe("Sort key, descending."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MAX_LIMIT)
    .optional()
    .describe(`Results to return (default ${DEFAULT_LIMIT}).`),
});

type SearchInput = z.infer<typeof inputSchema>;

function mapItem(kind: HubRepoKind, item: JsonRecord) {
  const id = str(item.id);
  return {
    id,
    url: id === null ? null : `${HUGGINGFACE_ORIGIN}/${webPrefix(kind)}${id}`,
    likes: count(item.likes),
    ...(kind === "space" ? { sdk: str(item.sdk) } : { downloads: num(item.downloads) }),
    ...(kind === "model"
      ? { pipeline_tag: str(item.pipeline_tag), library_name: str(item.library_name) }
      : {}),
    tags: strings(item.tags, TAGS_PER_ITEM),
    private: item.private === true,
    created_at: str(item.createdAt),
    last_modified: str(item.lastModified),
  };
}

function queryString(input: SearchInput, limit: number): string {
  const params = new URLSearchParams({
    sort: SORT_FIELDS[input.sort ?? "trending"],
    direction: "-1",
    limit: String(limit),
  });
  if (input.query?.trim()) params.set("search", input.query.trim());
  if (input.author?.trim()) params.set("author", input.author.trim());
  if (input.filter?.trim()) params.set("filter", input.filter.trim());
  return params.toString();
}

/**
 * Build the `huggingface_search` tool. `createHuggingfaceSearchTool()` searches public
 * repositories anonymously; pass `token` to include private ones the token can read and to get
 * a higher rate limit. Requests go only to `https://huggingface.co`.
 *
 * Throws `RangeError` at construction for a non-positive or fractional numeric option, or a blank
 * token or one with a control character. After construction every failure is a typed result.
 */
export function createHuggingfaceSearchTool(opts?: CreateHuggingfaceSearchToolOptions): CustomTool {
  const settings = huggingfaceClientSettings("createHuggingfaceSearchTool", opts);
  return Tool.create({
    name: opts?.name ?? "huggingface_search",
    description: opts?.description ?? DESCRIPTION,
    inputSchema,
    handler: async (input, ctx) => {
      const limit = input.limit ?? DEFAULT_LIMIT;
      try {
        const path = `${apiCollection(input.kind)}?${queryString(input, limit)}`;
        const { value, headers } = await getJson(settings, path, { signal: ctx?.signal });
        const items = requireArray(value, "search answer").map((raw) =>
          mapItem(input.kind, requireRecord(raw, "search item")),
        );
        return JSON.stringify({
          ok: true,
          kind: input.kind,
          query: input.query ?? null,
          total_returned: items.length,
          has_more: /rel="next"/.test(headers.get("link") ?? ""),
          items,
        });
      } catch (err) {
        return failureResult(err, { kind: input.kind });
      }
    },
  });
}
