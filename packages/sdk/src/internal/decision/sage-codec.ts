/**
 * Levanto's own decision wire, Sage's `POST /decide`: one content and one question per request.
 * It carries what Levanto's System One endpoint does not: an image as the content of a yes/no,
 * choice, scale or tags question, a list to sort, and tags judged together.
 *
 * Sources, read 2026-12-07: https://docs.levanto.ai/decision-model/sort.md, `tags.md`,
 * `images.md` and `limits.md`, and the OpenAPI at https://sage.levanto.ai/openapi.json
 * (`DecideRequestPublic`, `MetaPublic`, `UsagePublic`). The responses in the tests were recorded
 * from `levanto-sage-2` on the same day.
 *
 * Internal module, not part of the public API.
 */

import type { DecisionQuestion } from "../../types/decision.js";
import { choiceLabels } from "./decision-contract.js";
import type { SystemOneRead } from "./system-one-codec.js";

/** A read that answers, which is every read `/decide` produces: Sage has no refusal. */
type SageRead = Exclude<SystemOneRead, { kind: "refused" }>;

/** Sage's limits, from `limits.md`. */
export const SAGE_LIMITS = {
  sortItems: { min: 2, max: 120 },
  tags: { min: 1, max: 120 },
  /** Options of a choice whose content is an image; each costs its own pass over the image. */
  imageChoiceOptions: 20,
  scaleLevels: 26,
  imageBytes: 4 * 1024 * 1024,
  imageLongestEdge: 8192,
  imagePixels: 4096 * 4096,
} as const;

/** The `content` of a request: text, an image with optional text, or a list to sort. */
export type SageContent =
  | string
  | { kind: "image"; media: string; text?: string }
  | { kind: "list"; value: Array<{ id: string; content: string }> };

/** The tokens Sage billed, from `meta.usage`: the input count includes the image's tokens. */
export interface SageUsage {
  inputTokens: number;
  outputTokens: number;
}

/** What every answer carries besides its result. */
export interface SageMeta {
  model: string;
  usage?: SageUsage;
}

type Read<T> = { ok: true; value: T } | { ok: false; detail: string };

const QUESTION_ID = "q";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isProbability(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function isCount(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0;
}

/** A question Sage answers: every kind but a box, which Levanto refuses before any request. */
export type SageQuestion = Exclude<DecisionQuestion, { kind: "box" }>;

/** The levels of an integer score, its whole numbers from `min` to `max`. */
export function sageLevels(question: Extract<DecisionQuestion, { kind: "score" }>): number[] {
  const first = Math.ceil(question.min);
  return Array.from({ length: Math.floor(question.max) - first + 1 }, (_, i) => first + i);
}

/** The `question` object for a decision question asked about an image. */
export function sageDecisionQuestion(question: SageQuestion): Record<string, unknown> {
  const instructions =
    question.instructions !== undefined && question.instructions.trim().length > 0
      ? `${question.question}\n\n${question.instructions}`
      : question.question;
  const base = { id: QUESTION_ID, instructions };
  if (question.kind === "boolean") return { ...base, kind: "yesno" };
  if (question.kind === "choice") {
    const options = choiceLabels(question).map((option) => ({
      option,
      description: Array.isArray(question.options)
        ? null
        : (question.options as Record<string, string>)[option],
    }));
    return { ...base, kind: "choice", options };
  }
  return { ...base, kind: "scale", levels: sageLevels(question).map((level) => ({ level })) };
}

/** The `question` object for a sort. */
export function sageSortQuestion(instructions: string): Record<string, unknown> {
  return { id: QUESTION_ID, kind: "sort", instructions };
}

/** The `question` object for tags, `id` to `name` (Sage reads the name; the id comes back). */
export function sageTagsQuestion(
  tags: Readonly<Record<string, string | null>>,
  instructions: string | undefined,
): Record<string, unknown> {
  const specs = Object.entries(tags).map(([id, name]) => (name === null ? { id } : { id, name }));
  return {
    id: QUESTION_ID,
    kind: "tags",
    ...(instructions !== undefined ? { instructions } : {}),
    tags: specs,
  };
}

function readUsage(usage: unknown): Read<SageUsage | undefined> {
  if (usage === undefined || usage === null) return { ok: true, value: undefined };
  if (!isRecord(usage)) return { ok: false, detail: "meta.usage must be an object" };
  const input = usage.billed_input_tokens ?? usage.input_tokens;
  if (!isCount(input) || !isCount(usage.output_tokens)) {
    return { ok: false, detail: "meta.usage must count input and output tokens" };
  }
  return { ok: true, value: { inputTokens: input, outputTokens: usage.output_tokens } };
}

/** The `result` of a response of `kind`, with its meta, or what in it is not the documented shape. */
export function readSageEnvelope(
  raw: unknown,
  kind: string,
): Read<{ result: Record<string, unknown>; meta: SageMeta }> {
  if (!isRecord(raw)) return { ok: false, detail: "the body is not an object" };
  if (raw.kind !== kind) return { ok: false, detail: `kind must be "${kind}"` };
  if (!isRecord(raw.result)) return { ok: false, detail: "result must be an object" };
  const meta = raw.meta;
  if (!isRecord(meta) || typeof meta.model !== "string" || meta.model.length === 0) {
    return { ok: false, detail: "meta.model must be a non-empty string" };
  }
  const usage = readUsage(meta.usage);
  if (!usage.ok) return usage;
  const read: SageMeta = { model: meta.model, ...(usage.value ? { usage: usage.value } : {}) };
  return { ok: true, value: { result: raw.result, meta: read } };
}

/** A sort's order: every id sent, once each. */
export function readSageSort(
  result: Record<string, unknown>,
  ids: readonly string[],
): Read<{ order: string[]; confidence: number | null }> {
  const { sorted, confidence } = result;
  const sent = new Set(ids);
  if (
    !Array.isArray(sorted) ||
    sorted.length !== ids.length ||
    new Set(sorted).size !== ids.length ||
    !sorted.every((id) => typeof id === "string" && sent.has(id))
  ) {
    return { ok: false, detail: "sorted must list every item id once" };
  }
  if (confidence !== undefined && confidence !== null && !isProbability(confidence)) {
    return { ok: false, detail: "confidence must be from 0 to 1 or null" };
  }
  return { ok: true, value: { order: sorted as string[], confidence: confidence ?? null } };
}

type TagVerdict = { probability: number; applies: boolean | null };

function readVerdict(entry: Record<string, unknown>): Read<TagVerdict> {
  const { probability, applies } = entry;
  if (!isProbability(probability)) return { ok: false, detail: "probability must be from 0 to 1" };
  if (applies !== undefined && applies !== null && typeof applies !== "boolean") {
    return { ok: false, detail: "applies must be true, false or null" };
  }
  return { ok: true, value: { probability, applies: applies ?? null } };
}

/** One verdict per tag sent. */
export function readSageTags(
  result: Record<string, unknown>,
  ids: readonly string[],
): Read<Record<string, TagVerdict>> {
  const { tags } = result;
  const once = { ok: false as const, detail: "tags must hold one verdict per tag sent" };
  if (!Array.isArray(tags) || tags.length !== ids.length) return once;
  const verdicts: Record<string, TagVerdict> = {};
  for (const entry of tags) {
    const id = isRecord(entry) ? entry.id : undefined;
    if (typeof id !== "string" || !ids.includes(id) || Object.hasOwn(verdicts, id)) return once;
    const verdict = readVerdict(entry as Record<string, unknown>);
    if (!verdict.ok) return verdict;
    verdicts[id] = verdict.value;
  }
  return { ok: true, value: verdicts };
}

function readYesNo(result: Record<string, unknown>): Read<SageRead> {
  const { answer, probability } = result;
  if (!isProbability(probability)) return { ok: false, detail: "probability must be from 0 to 1" };
  if (answer !== "yes" && answer !== "no" && answer !== null) {
    return { ok: false, detail: 'answer must be "yes", "no" or null' };
  }
  return { ok: true, value: { kind: "boolean", probabilityTrue: probability } };
}

/** Pairs of `[key, probability]` from Sage's list, exactly `keys` in any order. */
function readDistribution(
  entries: unknown,
  field: "option" | "level",
  keys: readonly (string | number)[],
): Record<string, number> | undefined {
  if (!Array.isArray(entries) || entries.length !== keys.length) return undefined;
  const out: Record<string, number> = {};
  for (const entry of entries) {
    if (!isRecord(entry) || !isProbability(entry.probability)) return undefined;
    const key = entry[field];
    if (!keys.includes(key as string | number) || Object.hasOwn(out, String(key))) return undefined;
    out[String(key)] = entry.probability;
  }
  return out;
}

function readChoice(result: Record<string, unknown>, labels: readonly string[]): Read<SageRead> {
  const probabilities = readDistribution(result.probabilities, "option", labels);
  if (probabilities === undefined) {
    return { ok: false, detail: "probabilities must give every option one probability" };
  }
  const { chosen } = result;
  if (chosen !== null && (typeof chosen !== "string" || !labels.includes(chosen))) {
    return { ok: false, detail: "chosen must be one of the options or null" };
  }
  // Sage answers null when the options are too close to call; the most probable one is the answer.
  const choice =
    chosen ??
    labels.reduce((best, label) =>
      (probabilities[label] as number) > (probabilities[best] as number) ? label : best,
    );
  return { ok: true, value: { kind: "choice", choice, probabilities } };
}

function readScale(result: Record<string, unknown>, levels: readonly number[]): Read<SageRead> {
  const distribution = readDistribution(result.probabilities, "level", levels);
  if (distribution === undefined) {
    return { ok: false, detail: "probabilities must give every level one probability" };
  }
  const { expectation, confidence } = result;
  const first = levels[0] as number;
  const last = levels[levels.length - 1] as number;
  if (
    typeof expectation !== "number" ||
    !Number.isFinite(expectation) ||
    expectation < first ||
    expectation > last
  ) {
    return { ok: false, detail: `expectation must be from ${first} to ${last}` };
  }
  if (!isProbability(confidence)) return { ok: false, detail: "confidence must be from 0 to 1" };
  const probabilities = levels.map((level) => distribution[String(level)] as number);
  return {
    ok: true,
    value: { kind: "score", position: expectation - first, probabilities, confidence },
  };
}

/** The answer to a decision question asked about an image, read as a System One read. */
export function readSageDecision(
  result: Record<string, unknown>,
  question: SageQuestion,
): Read<SageRead> {
  if (question.kind === "boolean") return readYesNo(result);
  if (question.kind === "choice") return readChoice(result, choiceLabels(question));
  return readScale(result, sageLevels(question));
}

/** The response `kind` for a decision question. */
export function sageKind(question: SageQuestion): "yesno" | "choice" | "scale" {
  if (question.kind === "boolean") return "yesno";
  return question.kind === "choice" ? "choice" : "scale";
}
