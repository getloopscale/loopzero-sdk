/**
 * `huggingface_papers` — list the Hugging Face daily papers, search papers, or read one paper.
 *
 * Endpoints (Hub OpenAPI document `/.well-known/openapi.json`, read 2026-12-01):
 *   - `GET /api/daily_papers` with `date` (YYYY-MM-DD), `limit` (1 to 100) and `sort`
 *     (`publishedAt` or `trending`); each item is `{ paper: {...}, title, summary, ... }`.
 *   - `GET /api/papers/search` with `q` (at most 250 characters) and `limit` (1 to 120); the
 *     document gives no answer schema, so the shape comes from a payload recorded on 2026-12-01
 *     (the same `{ paper, ... }` items as the daily list).
 *   - `GET /api/papers/{paperId}`; a paper the Hub does not index answers 404.
 *
 * Return shape (always a JSON string):
 *   - list or search: `{ ok: true, mode: "daily" | "search", date?, query?, items }`
 *   - read: `{ ok: true, mode: "read", arxiv_id, title, url, published_at, authors, summary,
 *        summary_truncated, ai_summary, ai_keywords, upvotes, github_repo, project_page,
 *        linked_models, linked_datasets, linked_spaces, ... }`
 *   - `{ ok: false, error, ... }` with `invalid_arguments`, `not_found`, `validation_failed`,
 *     `rate_limited` (with `reset_at` and `retry_after_seconds`), `timeout` or another stable code.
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
  HUGGINGFACE_ORIGIN,
  type HuggingfaceClientOptions,
  huggingfaceClientSettings,
} from "./internal/huggingface-api.js";
import {
  count,
  isRecord,
  type JsonRecord,
  num,
  requireArray,
  requireRecord,
  str,
  strings,
} from "./internal/json-fields.js";

const FACTORY = "createHuggingfacePapersTool";
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;
const LIST_SUMMARY_CHARS = 600;
const LIST_AUTHORS = 10;
const READ_AUTHORS = 50;
const MAX_LINKED = 20;
const ARXIV_ID = /^\d{4}\.\d{4,5}(?:v\d{1,3})?$/;
const ISO_DATE = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;

/** Options for {@link createHuggingfacePapersTool}; every one is optional. */
export interface CreateHuggingfacePapersToolOptions extends HuggingfaceClientOptions {
  /** Name exposed to the model. Default `huggingface_papers`. */
  name?: string;
  /** Description exposed to the model. */
  description?: string;
  /** Longest abstract returned when reading one paper, in code points. Default 8000. */
  maxSummaryChars?: number;
}

const inputSchema = z.object({
  arxiv_id: z.string().max(20).optional().describe("Read this paper, e.g. 1706.03762."),
  query: z.string().max(250).optional().describe("Search papers by text."),
  date: z
    .string()
    .max(10)
    .optional()
    .describe("Daily papers of this day, YYYY-MM-DD (default: latest)."),
  sort: z
    .enum(["published", "trending"])
    .optional()
    .describe("Order of the daily list (default published)."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MAX_LIMIT)
    .optional()
    .describe(`Papers to list (default ${DEFAULT_LIMIT}).`),
});

type PapersInput = z.infer<typeof inputSchema>;

function describe(maxSummaryChars: number): string {
  return (
    "Hugging Face papers. Three modes: pass arxiv_id (e.g. 1706.03762) to read one paper; pass query " +
    "to search papers; pass neither to list the daily papers (optional date YYYY-MM-DD and sort " +
    `published or trending). limit 1 to ${MAX_LIMIT} (default ${DEFAULT_LIMIT}) for lists. List items ` +
    `have arxiv_id, title, url, published_at, upvotes, authors (first ${LIST_AUTHORS}) and summary cut ` +
    `at ${LIST_SUMMARY_CHARS} characters. Reading a paper returns title, authors, summary (cut at ` +
    `${maxSummaryChars} characters), ai_summary, ai_keywords, github_repo, project_page and the ids of ` +
    "linked models, datasets and Spaces. Failures are { ok: false, error } with error not_found (the " +
    "Hub does not index that paper), invalid_arguments, rate_limited (with reset_at and " +
    "retry_after_seconds), timeout or another stable code."
  );
}

function authorNames(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((author) => (isRecord(author) ? str(author.name) : null))
    .filter((name): name is string => name !== null)
    .slice(0, max);
}

function paperUrl(id: string | null): string | null {
  return id === null ? null : `${HUGGINGFACE_ORIGIN}/papers/${id}`;
}

function listItem(raw: unknown) {
  const entry = requireRecord(raw, "paper entry");
  const paper = isRecord(entry.paper) ? entry.paper : entry;
  const id = str(paper.id);
  return {
    arxiv_id: id,
    title: str(paper.title) ?? str(entry.title),
    url: paperUrl(id),
    published_at: str(paper.publishedAt) ?? str(entry.publishedAt),
    upvotes: count(paper.upvotes),
    authors: authorNames(paper.authors, LIST_AUTHORS),
    summary: cutText(str(paper.summary) ?? entry.summary, LIST_SUMMARY_CHARS).text,
  };
}

function linkedIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (isRecord(item) ? str(item.id) : null))
    .filter((id): id is string => id !== null)
    .slice(0, MAX_LINKED);
}

function readResult(paper: JsonRecord, maxSummaryChars: number) {
  const id = str(paper.id);
  const summary = cutText(paper.summary, maxSummaryChars);
  return {
    ok: true,
    mode: "read",
    arxiv_id: id,
    title: str(paper.title),
    url: paperUrl(id),
    published_at: str(paper.publishedAt),
    authors: authorNames(paper.authors, READ_AUTHORS),
    authors_total: Array.isArray(paper.authors) ? paper.authors.length : 0,
    summary: summary.text,
    summary_truncated: summary.truncated,
    ai_summary: cutText(paper.ai_summary, LIST_SUMMARY_CHARS).text || null,
    ai_keywords: strings(paper.ai_keywords, 20),
    upvotes: count(paper.upvotes),
    github_repo: str(paper.githubRepo),
    github_stars: num(paper.githubStars),
    project_page: str(paper.projectPage),
    linked_models: linkedIds(paper.linkedModels),
    linked_models_total: num(paper.numTotalModels),
    linked_datasets: linkedIds(paper.linkedDatasets),
    linked_datasets_total: num(paper.numTotalDatasets),
    linked_spaces: linkedIds(paper.linkedSpaces),
    linked_spaces_total: num(paper.numTotalSpaces),
  };
}

function invalidInput(input: PapersInput): string | undefined {
  const modes = [input.arxiv_id, input.query].filter((value) => value !== undefined).length;
  if (modes > 1) return "pass arxiv_id or query, not both";
  if (input.arxiv_id !== undefined && !ARXIV_ID.test(input.arxiv_id))
    return "arxiv_id must look like 1706.03762";
  if (input.date !== undefined && (modes > 0 || !ISO_DATE.test(input.date))) {
    return "date (YYYY-MM-DD) applies only to the daily list";
  }
  if (input.query !== undefined && input.query.trim() === "") return "query must not be blank";
  return undefined;
}

async function run(
  settings: FixedOriginClientSettings,
  input: PapersInput,
  maxSummaryChars: number,
  signal: AbortSignal | undefined,
) {
  const limit = String(input.limit ?? DEFAULT_LIMIT);
  if (input.arxiv_id !== undefined) {
    const { value } = await getJson(settings, `/api/papers/${input.arxiv_id}`, { signal });
    return readResult(requireRecord(value, "paper"), maxSummaryChars);
  }
  if (input.query !== undefined) {
    const params = new URLSearchParams({ q: input.query.trim(), limit });
    const { value } = await getJson(settings, `/api/papers/search?${params}`, { signal });
    return {
      ok: true,
      mode: "search",
      query: input.query.trim(),
      items: requireArray(value, "search answer").slice(0, Number(limit)).map(listItem),
    };
  }
  const params = new URLSearchParams({
    limit,
    sort: input.sort === "trending" ? "trending" : "publishedAt",
  });
  if (input.date !== undefined) params.set("date", input.date);
  const { value } = await getJson(settings, `/api/daily_papers?${params}`, { signal });
  return {
    ok: true,
    mode: "daily",
    date: input.date ?? null,
    items: requireArray(value, "daily papers").map(listItem),
  };
}

/**
 * Build the `huggingface_papers` tool. Papers are public, so no token is needed; one only raises
 * the rate limit. Requests go only to `https://huggingface.co`.
 *
 * Throws `RangeError` at construction for a non-positive or fractional numeric option, or a blank
 * token or one with a control character. After construction every failure is a typed result.
 */
export function createHuggingfacePapersTool(opts?: CreateHuggingfacePapersToolOptions): CustomTool {
  const settings = huggingfaceClientSettings(FACTORY, opts);
  const maxSummaryChars = requirePositiveInteger(
    FACTORY,
    "maxSummaryChars",
    opts?.maxSummaryChars ?? 8000,
  );
  return Tool.create({
    name: opts?.name ?? "huggingface_papers",
    description: opts?.description ?? describe(maxSummaryChars),
    inputSchema,
    handler: async (input, ctx) => {
      const reason = invalidInput(input);
      if (reason !== undefined)
        return JSON.stringify({ ok: false, error: "invalid_arguments", reason });
      try {
        return JSON.stringify(await run(settings, input, maxSummaryChars, ctx?.signal));
      } catch (err) {
        return failureResult(err, input.arxiv_id === undefined ? {} : { arxiv_id: input.arxiv_id });
      }
    },
  });
}
