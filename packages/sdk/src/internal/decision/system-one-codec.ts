/**
 * The pure half of a System One decision: mapping `DecisionQuestion`s onto one `/systemone`
 * request, checking it against a provider's documented limits, and reading the answers back. No
 * I/O.
 *
 * System One is the decision wire TypeSafe published for Jev: a `state`, named typed `questions`
 * (`noul`, `choice`, `score`) and `answers` under the same names. Liquid AI, Celeris, Fastino,
 * Levanto, Nace and SubQ each serve it at `POST <base>/systemone`, with small differences that a
 * {@link SystemOneDialect} names: which field carries a score's weighted position, whether
 * `confidence` is guaranteed, and the per-request limits. Sources, all read 2026-12-03:
 * https://docs.liquid.ai/lfm/models/d1.md, https://docs.celeris.ai/decisions.md,
 * https://docs.fastino.ai/inference/systemone.md, https://docs.levanto.ai/systemone.md,
 * https://console.nace.ai/docs/drex/api-reference/systemone.md and
 * https://docs.subq.ai/markdown/endpoints/decisions-api.md.
 *
 * The checks on the answers follow OpenClaw's `src/decisions/systemone-codec.ts`: a boolean goes on
 * the wire as `noul`, a score's distribution comes back keyed by rubric position (`"0"`, `"1"`,
 * ...) and is read by position, never by key order, and `{ "type": "refusal" }` is that one
 * question's refusal.
 *
 * Mapping from the SDK's question:
 * - the state is the question's `context`: a string or a JSON object as is, anything else as JSON
 *   text, and the empty string when there is none;
 * - the wire `instructions` are the question text, then the question's `instructions` after a
 *   blank line;
 * - a choice's options become `criteria` (a label array maps each label to `null`, which System One
 *   reads as "the label says enough");
 * - an integer score becomes a rubric with one level per whole number from `min` to `max`.
 *
 * Internal module, not part of the public API.
 */

import type { DecisionBox, DecisionQuestion, ScoreDecisionQuestion } from "../../types/decision.js";
import { choiceLabels } from "./decision-contract.js";
import {
  rangeAnswer,
  rangeWire,
  readRange,
  type SystemOneRangeEstimate,
} from "./system-one-range.js";

/** What differs between the providers that serve System One. */
export interface SystemOneDialect {
  /** The provider's name in reasons and messages, e.g. `"Liquid"`. */
  displayName: string;
  /** The answer field that carries a score's probability-weighted position on the rubric. */
  positionField: "score" | "expected_level";
  /** Whether choice and score answers must carry `confidence`. */
  requireConfidence: boolean;
  /** Whether a `noul` answer's `confidence` is read into the estimate. */
  readBooleanConfidence: boolean;
  /** Most questions in one request. */
  maxQuestions: number;
  /** The request body limit, when the provider documents one. */
  bodyLimit?: { bytes: number; inclusive: boolean };
  /** Most options in one choice question, when the provider documents a limit. */
  maxOptions?: number;
  /** Most levels in one score question, when the provider documents a limit. */
  maxLevels?: number;
  /**
   * Whether a score answer must carry `legend`, each level's index mapped to the criterion sent for
   * it. A provider that documents one echoes the rubric it scored on, so a mismatch means the answer
   * is about another question.
   */
  scoreLegend?: boolean;
  /** Whether the provider answers `box` questions (a place in an image). */
  box?: boolean;
}

/** Why a valid question cannot go to a System One provider. */
export type SystemOneUnsupportedReason =
  | "score_not_integer"
  | "too_many_options"
  | "too_many_levels"
  | "box_not_supported";

/** One question as it will be asked. */
export interface SystemOneQuestionPlan {
  question: DecisionQuestion;
  /** The `questions` entry on the wire. */
  wire: Record<string, unknown>;
  /** The state the question is asked about; questions with an equal state share a request. */
  state: string | Record<string, unknown>;
}

export type SystemOnePlanOutcome =
  | { ok: true; plan: SystemOneQuestionPlan }
  | { ok: false; unsupported: SystemOneUnsupportedReason; detail: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stateOf(context: DecisionQuestion["context"]): string | Record<string, unknown> {
  if (context === undefined) return "";
  if (typeof context === "string") return context;
  return isRecord(context) ? context : JSON.stringify(context, null, 2);
}

function unsupported(
  reason: SystemOneUnsupportedReason,
  detail: string,
): Extract<SystemOnePlanOutcome, { ok: false }> {
  return { ok: false, unsupported: reason, detail };
}

function choicePlan(
  question: Extract<DecisionQuestion, { kind: "choice" }>,
  dialect: SystemOneDialect,
): { ok: true; criteria: Record<string, unknown> } | Extract<SystemOnePlanOutcome, { ok: false }> {
  const labels = choiceLabels(question);
  if (dialect.maxOptions !== undefined && labels.length > dialect.maxOptions) {
    const detail = `${dialect.displayName} accepts at most ${dialect.maxOptions} options, got ${labels.length}`;
    return unsupported("too_many_options", detail);
  }
  const criteria = Array.isArray(question.options)
    ? Object.fromEntries(labels.map((label) => [label, null]))
    : { ...question.options };
  return { ok: true, criteria };
}

function scoreLevels(
  question: Extract<DecisionQuestion, { kind: "score" }>,
  dialect: SystemOneDialect,
): { ok: true; levels: string[] } | Extract<SystemOnePlanOutcome, { ok: false }> {
  const { min, max, integer } = question;
  if (integer !== true) {
    const detail =
      `${dialect.displayName} scores on a rubric of discrete levels; set integer: true so the ` +
      `levels are the whole numbers from ${min} to ${max}`;
    return unsupported("score_not_integer", detail);
  }
  const count = Math.floor(max) - Math.ceil(min) + 1;
  if (count < 2) {
    return unsupported(
      "score_not_integer",
      `the range ${min} to ${max} holds fewer than two whole numbers`,
    );
  }
  if (dialect.maxLevels !== undefined && count > dialect.maxLevels) {
    const detail = `${dialect.displayName} accepts at most ${dialect.maxLevels} levels, and ${min} to ${max} holds ${count}`;
    return unsupported("too_many_levels", detail);
  }
  return { ok: true, levels: Array.from({ length: count }, (_, i) => String(Math.ceil(min) + i)) };
}

function instructionsOf(question: DecisionQuestion): string {
  return question.instructions !== undefined && question.instructions.trim().length > 0
    ? `${question.question}\n\n${question.instructions}`
    : question.question;
}

/**
 * Map an already valid score `question` onto the wire as a number estimate over `min` to `max`
 * (`system-one-range.ts`), whatever its `integer`. Only a provider that documents number estimates
 * takes it.
 */
export function planSystemOneRange(question: ScoreDecisionQuestion): SystemOneQuestionPlan {
  const wire = rangeWire(question, instructionsOf(question));
  return { question, state: stateOf(question.context), wire };
}

/** Map an already valid `question` onto the wire, or say why the provider cannot answer it. */
export function planSystemOneQuestion(
  question: DecisionQuestion,
  dialect: SystemOneDialect,
): SystemOnePlanOutcome {
  const instructions = instructionsOf(question);
  const state = stateOf(question.context);
  if (question.kind === "box") {
    if (dialect.box !== true) {
      const detail = `${dialect.displayName} does not answer box questions; TypeSafe and Liquid do`;
      return unsupported("box_not_supported", detail);
    }
    return { ok: true, plan: { question, state, wire: { type: "box", instructions } } };
  }
  if (question.kind === "boolean") {
    return { ok: true, plan: { question, state, wire: { type: "noul", instructions } } };
  }
  if (question.kind === "choice") {
    const choice = choicePlan(question, dialect);
    if (!choice.ok) return choice;
    const wire = { type: "choice", instructions, criteria: choice.criteria };
    return { ok: true, plan: { question, state, wire } };
  }
  const score = scoreLevels(question, dialect);
  if (!score.ok) return score;
  const wire = { type: "score", instructions, criteria: score.levels };
  return { ok: true, plan: { question, state, wire } };
}

/** The wire `questions` object for plans that share one state, named `q0`, `q1`, ... */
export function systemOneQuestions(
  plans: readonly SystemOneQuestionPlan[],
): Record<string, Record<string, unknown>> {
  return Object.fromEntries(plans.map((plan, index) => [`q${index}`, plan.wire]));
}

function isProbability(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function isTokenCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function sameKeys(record: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(record);
  return keys.length === expected.length && expected.every((key) => Object.hasOwn(record, key));
}

export type Read<T> = { ok: true; value: T } | { ok: false; detail: string };

/** A boolean estimate: the probability of yes, and the provider's confidence when it gives one. */
export interface SystemOneBooleanEstimate {
  kind: "boolean";
  probabilityTrue: number;
  confidence?: number;
}

/** A choice estimate: one probability per option label. */
export interface SystemOneChoiceEstimate {
  kind: "choice";
  probabilities: Record<string, number>;
  confidence?: number;
}

/** A score estimate: the weighted position from 0, and the probability of each level in order. */
export interface SystemOneScoreEstimate {
  kind: "score";
  position: number;
  probabilities: number[];
  confidence?: number;
}

/** A box estimate: the rectangle, and the provider's measures when it gives them. */
export interface SystemOneBoxEstimate {
  kind: "box";
  box: DecisionBox;
  /** How sure the provider is of the rectangle, from 0 to 1, when it reports it. */
  confidence?: number;
  /** Liquid's probability that the target is in the image at all. */
  found?: number;
}

export type SystemOneEstimate =
  | SystemOneBooleanEstimate
  | SystemOneChoiceEstimate
  | SystemOneScoreEstimate
  | SystemOneRangeEstimate
  | SystemOneBoxEstimate;

/**
 * A decoded answer: the provider's estimate, or its refusal of that question. A choice keeps the
 * option the provider selected: that, not the largest rounded probability, is its answer.
 */
export type SystemOneRead =
  | SystemOneBooleanEstimate
  | SystemOneScoreEstimate
  | SystemOneRangeEstimate
  | SystemOneBoxEstimate
  | (SystemOneChoiceEstimate & { choice: string })
  | { kind: "refused" };

/** `confidence` read into `target` when present; a missing value fails only when it is required. */
function withConfidence<T extends object>(
  target: T,
  raw: Record<string, unknown>,
  required: boolean,
): Read<T & { confidence?: number }> {
  const { confidence } = raw;
  if (confidence === undefined || confidence === null) {
    return required ? { ok: false, detail: "confidence is missing" } : { ok: true, value: target };
  }
  if (!isProbability(confidence)) return { ok: false, detail: "confidence must be from 0 to 1" };
  return { ok: true, value: { ...target, confidence } };
}

function readBoolean(raw: Record<string, unknown>, dialect: SystemOneDialect): Read<SystemOneRead> {
  if (raw.type !== "noul") return { ok: false, detail: "it is not a noul answer" };
  if (!isProbability(raw.noul))
    return { ok: false, detail: "noul must be a probability from 0 to 1" };
  const estimate: SystemOneBooleanEstimate = { kind: "boolean", probabilityTrue: raw.noul };
  return dialect.readBooleanConfidence
    ? withConfidence(estimate, raw, false)
    : { ok: true, value: estimate };
}

function readChoice(
  raw: Record<string, unknown>,
  labels: readonly string[],
  dialect: SystemOneDialect,
): Read<SystemOneRead> {
  const { choice, probabilities } = raw;
  if (raw.type !== "choice") return { ok: false, detail: "it is not a choice" };
  if (typeof choice !== "string" || !labels.includes(choice)) {
    return { ok: false, detail: `choice ${JSON.stringify(choice)} is not an option` };
  }
  if (
    !isRecord(probabilities) ||
    !sameKeys(probabilities, labels) ||
    !Object.values(probabilities).every(isProbability)
  ) {
    return { ok: false, detail: "probabilities must give each option one probability from 0 to 1" };
  }
  const estimate = {
    kind: "choice" as const,
    choice,
    probabilities: probabilities as Record<string, number>,
  };
  return withConfidence(estimate, raw, dialect.requireConfidence);
}

/** True when `legend` maps "0" to `criteria.length - 1` onto the criteria sent, in order. */
function legendMatches(legend: unknown, criteria: readonly string[]): boolean {
  const keys = criteria.map((_, index) => String(index));
  return (
    isRecord(legend) &&
    sameKeys(legend, keys) &&
    criteria.every((criterion, index) => legend[String(index)] === criterion)
  );
}

function readScore(
  raw: Record<string, unknown>,
  criteria: readonly string[],
  dialect: SystemOneDialect,
): Read<SystemOneRead> {
  const levels = criteria.length;
  const { probabilities } = raw;
  const position = raw[dialect.positionField];
  if (raw.type !== "score") return { ok: false, detail: "it is not a score" };
  if (
    typeof position !== "number" ||
    !Number.isFinite(position) ||
    position < 0 ||
    position > levels - 1
  ) {
    return { ok: false, detail: `${dialect.positionField} must be from 0 to ${levels - 1}` };
  }
  const keys = Array.from({ length: levels }, (_, index) => String(index));
  if (
    !isRecord(probabilities) ||
    !sameKeys(probabilities, keys) ||
    !Object.values(probabilities).every(isProbability)
  ) {
    return {
      ok: false,
      detail: `probabilities must give levels "0" to "${levels - 1}" one probability each`,
    };
  }
  if (dialect.scoreLegend === true && !legendMatches(raw.legend, criteria)) {
    return { ok: false, detail: "legend must map each level to the criterion sent for it" };
  }
  const ordered = keys.map((key) => probabilities[key] as number);
  const estimate = { kind: "score" as const, position, probabilities: ordered };
  return withConfidence(estimate, raw, dialect.requireConfidence);
}

const BOX_EDGES = ["top", "bottom", "left", "right"] as const;

/** A rectangle with its four edges from 0 to 1, `left < right` and `top < bottom`, nothing else. */
function readRectangle(box: unknown): Read<DecisionBox> {
  if (!isRecord(box) || !sameKeys(box, BOX_EDGES)) {
    return { ok: false, detail: "box must hold exactly top, bottom, left and right" };
  }
  if (!BOX_EDGES.every((edge) => isProbability(box[edge]))) {
    return { ok: false, detail: "each box edge must be a fraction from 0 to 1" };
  }
  const { top, bottom, left, right } = box as unknown as DecisionBox;
  if (!(left < right && top < bottom)) {
    return { ok: false, detail: "a box needs left < right and top < bottom" };
  }
  return { ok: true, value: { top, bottom, left, right } };
}

/**
 * A box answer. Liquid answers `box: null` with `found` below 0.5 when the target is not in the
 * image, which is that question's refusal: there is no rectangle to give.
 */
function readBox(raw: Record<string, unknown>): Read<SystemOneRead> {
  if (raw.type !== "box") return { ok: false, detail: "it is not a box" };
  const { found } = raw;
  if (found !== undefined && !isProbability(found)) {
    return { ok: false, detail: "found must be from 0 to 1" };
  }
  if (raw.box === null) return { ok: true, value: { kind: "refused" } };
  const rectangle = readRectangle(raw.box);
  if (!rectangle.ok) return rectangle;
  const estimate: SystemOneBoxEstimate = {
    kind: "box",
    box: rectangle.value,
    ...(found !== undefined ? { found } : {}),
  };
  return withConfidence(estimate, raw, false);
}

function readAnswer(
  plan: SystemOneQuestionPlan,
  raw: unknown,
  dialect: SystemOneDialect,
): Read<SystemOneRead> {
  if (!isRecord(raw)) return { ok: false, detail: "it is not an object" };
  if (raw.type === "refusal") return { ok: true, value: { kind: "refused" } };
  const { question } = plan;
  if (question.kind === "box") return readBox(raw);
  if (question.kind === "boolean") return readBoolean(raw, dialect);
  if (question.kind === "choice") return readChoice(raw, choiceLabels(question), dialect);
  if (plan.wire.type === "number") return readRange(raw, [question.min, question.max]);
  return readScore(raw, plan.wire.criteria as string[], dialect);
}

/** A 2xx `/systemone` body, read against the questions it answers. */
export interface SystemOneResponse {
  model: string;
  usage: { inputTokens: number; outputTokens: number };
  /** One read per plan, in plan order. */
  answers: SystemOneRead[];
}

/** Read a 2xx `/systemone` body, or say what in it is not the documented shape. */
export function decodeSystemOneResponse(
  plans: readonly SystemOneQuestionPlan[],
  payload: unknown,
  dialect: SystemOneDialect,
): Read<SystemOneResponse> {
  if (!isRecord(payload)) return { ok: false, detail: "the body is not a JSON object" };
  const { model, answers, usage } = payload;
  if (typeof model !== "string" || model.length === 0) {
    return { ok: false, detail: "model is missing" };
  }
  if (!isRecord(usage) || !isTokenCount(usage.input_tokens) || !isTokenCount(usage.output_tokens)) {
    return {
      ok: false,
      detail: "usage must carry input_tokens and output_tokens as whole numbers",
    };
  }
  const names = plans.map((_, index) => `q${index}`);
  if (!isRecord(answers) || !sameKeys(answers, names)) {
    return { ok: false, detail: `answers must hold exactly ${names.join(", ")}` };
  }
  const reads: SystemOneRead[] = [];
  for (const [index, plan] of plans.entries()) {
    const read = readAnswer(plan, answers[`q${index}`], dialect);
    if (!read.ok) return { ok: false, detail: `answer q${index}: ${read.detail}` };
    reads.push(read.value);
  }
  const counts = { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens };
  return { ok: true, value: { model, usage: counts, answers: reads } };
}

/** An answer value: a boolean, a label, a number or a box. */
export type SystemOneValue = boolean | string | number | DecisionBox;

/** The answer, its reason in words, and the estimate, from a read that is not a refusal. */
export function systemOneAnswer(args: {
  question: DecisionQuestion;
  read: Exclude<SystemOneRead, { kind: "refused" }>;
  booleanThreshold: number;
  displayName: string;
}): { value: SystemOneValue; reason: string; estimate: SystemOneEstimate } {
  const { question, read, booleanThreshold, displayName } = args;
  if (read.kind === "box") {
    const { top, bottom, left, right } = read.box;
    const sure = read.confidence === undefined ? "" : ` with confidence ${read.confidence}`;
    return {
      value: read.box,
      reason: `${displayName} placed the target at top ${top}, bottom ${bottom}, left ${left}, right ${right}${sure}`,
      estimate: read,
    };
  }
  if (read.kind === "boolean") {
    return {
      value: read.probabilityTrue >= booleanThreshold,
      reason: `${displayName} put probability ${read.probabilityTrue} on yes; the threshold is ${booleanThreshold}`,
      estimate: read,
    };
  }
  if (read.kind === "range") return { ...rangeAnswer(read, displayName), estimate: read };
  const confidence = read.confidence === undefined ? "" : ` and confidence ${read.confidence}`;
  if (read.kind === "choice") {
    const { choice, ...estimate } = read;
    return {
      value: choice,
      reason: `${displayName} chose "${choice}" with probability ${read.probabilities[choice]}${confidence}`,
      estimate,
    };
  }
  const min = question.kind === "score" ? Math.ceil(question.min) : 0;
  const value = min + Math.round(read.position);
  const where = `${displayName} placed the answer at ${min + read.position} on the scale`;
  return {
    value,
    reason: `${where} (rounded to ${value})${confidence.replace(" and", " with")}`,
    estimate: read,
  };
}
