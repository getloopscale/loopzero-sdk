/**
 * The decisions only Levanto's own endpoint, Sage's `POST /decide`, answers, which OpenClaw's
 * Levanto extension also asks: `sortLevantoItems` ranks a list, and `tagLevantoContent` gives a
 * verdict per tag on text, an image, or both. Yes/no, choice and score questions, image or not,
 * go through `evaluateNativeDecision` with `provider: "levanto"`.
 *
 * Contract: https://docs.levanto.ai/decision-model/sort.md and `tags.md`, read 2026-12-07.
 */

import { DecisionRequestError } from "./decision-evaluation.js";
import {
  readSageSort,
  readSageTags,
  SAGE_LIMITS,
  type SageContent,
  sageSortQuestion,
  sageTagsQuestion,
} from "./internal/decision/sage-codec.js";
import {
  askSage,
  sageCall,
  sageImageProblem,
  sageOptionsProblem,
} from "./internal/decision/sage-run.js";
import type {
  LevantoSageOptions,
  LevantoSortQuestion,
  LevantoSortResult,
  LevantoTagsQuestion,
  LevantoTagsResult,
} from "./types/levanto-sage.js";

/** The model `/decide` answers with; the request names none. */
const SAGE_MODEL = "levanto-sage-2";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function countProblem(field: string, count: number, range: { min: number; max: number }) {
  return count < range.min || count > range.max
    ? `${field} must hold ${range.min} to ${range.max} entries, got ${count}`
    : undefined;
}

function sortProblem(question: LevantoSortQuestion): string | undefined {
  if (!isRecord(question)) return "the question must be an object";
  if (!nonEmpty(question.instructions)) return "instructions must be a non-empty string";
  if (!isRecord(question.items)) return "items must be a record of id to text";
  const entries = Object.entries(question.items);
  const bad = entries.find(([id, text]) => !nonEmpty(id) || !nonEmpty(text));
  if (bad !== undefined) return `items.${bad[0]} must be a non-empty id with non-empty text`;
  return countProblem("items", entries.length, SAGE_LIMITS.sortItems);
}

/** The tags as id to name, or what is wrong with them. */
function tagSpecs(tags: unknown): Checked<Record<string, string | null>> {
  if (!Array.isArray(tags) && !isRecord(tags)) {
    return { ok: false, detail: "tags must be an array of ids or a record" };
  }
  const ids: unknown[] = Array.isArray(tags) ? tags : Object.keys(tags);
  if (new Set(ids).size !== ids.length) return { ok: false, detail: "tags must not repeat an id" };
  const specs = Array.isArray(tags)
    ? Object.fromEntries(tags.map((id) => [id, null]))
    : (tags as Record<string, unknown>);
  const bad = ids.findIndex((id) => {
    const name = specs[id as string];
    return !nonEmpty(id) || (name !== null && !nonEmpty(name));
  });
  if (bad !== -1) {
    return { ok: false, detail: `tags[${bad}] must be a non-empty id with a name or null` };
  }
  const count = countProblem("tags", ids.length, SAGE_LIMITS.tags);
  return count !== undefined
    ? { ok: false, detail: count }
    : { ok: true, value: specs as Record<string, string | null> };
}

type Checked<T> = { ok: true; value: T } | { ok: false; detail: string };

function tagsContent(question: LevantoTagsQuestion): Checked<SageContent> {
  const { content, image } = question;
  if (content !== undefined && !nonEmpty(content)) {
    return { ok: false, detail: "content must be a non-empty string" };
  }
  if (image === undefined) {
    return content === undefined
      ? { ok: false, detail: "give content, image, or both" }
      : { ok: true, value: content };
  }
  const problem = sageImageProblem(image, "image");
  if (problem !== undefined) return { ok: false, detail: problem };
  const text = content !== undefined ? { text: content } : {};
  return { ok: true, value: { kind: "image", media: image, ...text } };
}

function usageOf(meta: { usage?: { inputTokens: number; outputTokens: number } }) {
  return meta.usage !== undefined ? { usage: meta.usage } : {};
}

/**
 * Rank a list with Levanto's Sage: `order` holds every item id once, first first, and
 * `confidence` how far to trust the whole order.
 *
 * ```ts
 * const triage = await sortLevantoItems({
 *   instructions: "Most urgent first.",
 *   items: { typo: "Spelling mistake on the FAQ page.", db_down: "The database is unreachable." },
 * });
 * triage.order; // ["db_down", "typo"]
 * ```
 *
 * Rejects with {@link DecisionRequestError} for an invalid question or options (fewer than 2 or
 * more than 120 items, an empty id or text) before any request, `AuthenticationError`
 * (`native_decision_missing_api_key`) when no key is set, and `NativeDecisionError`
 * (`provider: "levanto"`) when the request fails or the order is not every id once.
 *
 * @public
 */
export async function sortLevantoItems(
  question: LevantoSortQuestion,
  options: LevantoSageOptions = {},
): Promise<LevantoSortResult> {
  const problem = sortProblem(question) ?? sageOptionsProblem(options);
  if (problem !== undefined) throw new DecisionRequestError(problem);
  const ids = Object.keys(question.items);
  const content: SageContent = {
    kind: "list",
    value: Object.entries(question.items).map(([id, text]) => ({ id, content: text })),
  };
  const { value, meta } = await askSage(
    sageCall(options, SAGE_MODEL),
    { content, question: sageSortQuestion(question.instructions), kind: "sort" },
    (result) => readSageSort(result, ids),
  );
  return { ...value, model: meta.model, ...usageOf(meta) };
}

/**
 * Give a verdict per tag with Levanto's Sage, on text, an image, or an image with its text. Sage
 * judges the tags together, against each other.
 *
 * ```ts
 * const moderation = await tagLevantoContent({
 *   instructions: "Tag the moderation issues in this post.",
 *   content: post,
 *   tags: { spam: "spam: unsolicited bulk posting", promotion: "promotion: advertises a service" },
 * });
 * moderation.tags.promotion; // { probability: 0.99, applies: true }
 * ```
 *
 * An image is checked against Sage's limits before the request: PNG, JPEG or WebP, at most 4 MiB
 * decoded, a longest edge of at most 8192 pixels and at most 4096 x 4096 pixels in all.
 *
 * Rejects with {@link DecisionRequestError} for an invalid question, image or options before any
 * request, `AuthenticationError` (`native_decision_missing_api_key`) when no key is set, and
 * `NativeDecisionError` (`provider: "levanto"`) when the request fails or the answer does not
 * give exactly one verdict per tag.
 *
 * @public
 */
export async function tagLevantoContent(
  question: LevantoTagsQuestion,
  options: LevantoSageOptions = {},
): Promise<LevantoTagsResult> {
  if (!isRecord(question)) throw new DecisionRequestError("the question must be an object");
  const { instructions } = question;
  if (instructions !== undefined && !nonEmpty(instructions)) {
    throw new DecisionRequestError("instructions must be a non-empty string when given");
  }
  const tags = tagSpecs(question.tags);
  if (!tags.ok) throw new DecisionRequestError(tags.detail);
  const content = tagsContent(question);
  if (!content.ok) throw new DecisionRequestError(content.detail);
  const problem = sageOptionsProblem(options);
  if (problem !== undefined) throw new DecisionRequestError(problem);
  const { value, meta } = await askSage(
    sageCall(options, SAGE_MODEL),
    {
      content: content.value,
      question: sageTagsQuestion(tags.value, instructions),
      kind: "tags",
    },
    (result) => readSageTags(result, Object.keys(tags.value)),
  );
  return { tags: value, model: meta.model, ...usageOf(meta) };
}
