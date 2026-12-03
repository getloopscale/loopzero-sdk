/**
 * The pure half of a Liquid decision: mapping `DecisionQuestion`s onto one `/systemone` request,
 * checking it against Liquid's documented limits, and reading the answers back. No I/O.
 *
 * Contract: https://docs.liquid.ai/lfm/models/d1.md, read 2026-12-03. The wire mapping and the
 * checks on the answers follow OpenClaw's `extensions/liquid-ai/decision-codec.ts` and
 * `src/decisions/systemone-codec.ts`: a boolean goes on the wire as `noul`, a score's distribution
 * comes back keyed by rubric position (`"0"`, `"1"`, ...) and is read by position, never by key
 * order, and `{ "type": "refusal" }` is that one question's refusal.
 *
 * Mapping from the SDK's question:
 * - the state is the question's `context`: a string or a JSON object as is, anything else as JSON
 *   text, and the empty string when there is none;
 * - the wire `instructions` are the question text, then the question's `instructions` after a
 *   blank line (Liquid's own examples put the question itself in `instructions`);
 * - a choice's options become `criteria` (a label array maps each label to `null`, which Liquid
 *   reads as "the label says enough");
 * - an integer score becomes a rubric with one level per whole number from `min` to `max`.
 *
 * @internal
 */

import type { DecisionQuestion } from "../../types/decision.js";
import type {
  LiquidDecisionEstimate,
  LiquidUnsupportedReason,
} from "../../types/liquid-decision.js";
import { choiceLabels } from "./decision-contract.js";

/** Liquid: "Keep the entire JSON body under 4.5 MB, including Base64 image data, state, and questions". */
export const MAX_LIQUID_BODY_BYTES = 4_500_000;
/** Liquid: "up to 128 questions" in one call. */
export const MAX_LIQUID_QUESTIONS_PER_CALL = 128;
/** Liquid: up to 8 images and up to 8 clips per request. */
const MAX_IMAGES = 8;
const MAX_CLIPS = 8;
const IMAGE_DATA_URL = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const AUDIO_DATA_URL = /^data:audio\/(?:wav|mpeg|flac|ogg);base64,[A-Za-z0-9+/]+={0,2}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One question as Liquid will ask it. */
export interface LiquidQuestionPlan {
  question: DecisionQuestion;
  /** The `questions` entry on the wire. */
  wire: Record<string, unknown>;
  /** The state the question is asked about; questions with an equal state share a request. */
  state: string | Record<string, unknown>;
}

export type LiquidPlanOutcome =
  | { ok: true; plan: LiquidQuestionPlan }
  | { ok: false; unsupported: LiquidUnsupportedReason; detail: string };

function stateOf(context: DecisionQuestion["context"]): string | Record<string, unknown> {
  if (context === undefined) return "";
  if (typeof context === "string") return context;
  return isRecord(context) ? context : JSON.stringify(context, null, 2);
}

/** Map an already valid `question` onto Liquid's wire, or say why Liquid cannot answer it. */
export function planLiquidQuestion(question: DecisionQuestion): LiquidPlanOutcome {
  const instructions =
    question.instructions !== undefined && question.instructions.trim().length > 0
      ? `${question.question}\n\n${question.instructions}`
      : question.question;
  const state = stateOf(question.context);
  if (question.kind === "boolean") {
    return { ok: true, plan: { question, state, wire: { type: "noul", instructions } } };
  }
  if (question.kind === "choice") {
    const criteria = Array.isArray(question.options)
      ? Object.fromEntries(choiceLabels(question).map((label) => [label, null]))
      : { ...question.options };
    return {
      ok: true,
      plan: { question, state, wire: { type: "choice", instructions, criteria } },
    };
  }
  if (question.integer !== true) {
    return {
      ok: false,
      unsupported: "score_not_integer",
      detail:
        "Liquid scores on a rubric of discrete levels; set integer: true so the levels are the " +
        `whole numbers from ${question.min} to ${question.max}`,
    };
  }
  const levels: string[] = [];
  for (let level = Math.ceil(question.min); level <= Math.floor(question.max); level += 1) {
    levels.push(String(level));
  }
  if (levels.length < 2) {
    return {
      ok: false,
      unsupported: "score_not_integer",
      detail: `the range ${question.min} to ${question.max} holds fewer than two whole numbers`,
    };
  }
  return {
    ok: true,
    plan: { question, state, wire: { type: "score", instructions, criteria: levels } },
  };
}

interface MediaSpec {
  field: string;
  limit: number;
  pattern: RegExp;
  kinds: string;
}

const IMAGE_SPEC: MediaSpec = {
  field: "images",
  limit: MAX_IMAGES,
  pattern: IMAGE_DATA_URL,
  kinds: "PNG, JPEG or WebP",
};
const AUDIO_SPEC: MediaSpec = {
  field: "audio",
  limit: MAX_CLIPS,
  pattern: AUDIO_DATA_URL,
  kinds: "WAV, MPEG, FLAC or OGG",
};

function mediaProblem(values: readonly string[] | undefined, spec: MediaSpec): string | undefined {
  if (values === undefined) return undefined;
  const { field, limit, pattern, kinds } = spec;
  if (!Array.isArray(values) || values.length === 0 || values.length > limit) {
    return `${field} must hold 1 to ${limit} entries when given`;
  }
  const bad = values.findIndex((value) => typeof value !== "string" || !pattern.test(value));
  return bad === -1 ? undefined : `${field}[${bad}] is not a base64 data URL of ${kinds}`;
}

/** What is wrong with the media options, or `undefined`. */
export function liquidMediaProblem(
  images: readonly string[] | undefined,
  audio: readonly string[] | undefined,
): string | undefined {
  return mediaProblem(images, IMAGE_SPEC) ?? mediaProblem(audio, AUDIO_SPEC);
}

/** The `/systemone` JSON body for questions that share one state, named `q0`, `q1`, ... */
export function encodeLiquidBody(args: {
  model: string;
  state: string | Record<string, unknown>;
  plans: readonly LiquidQuestionPlan[];
  images: readonly string[] | undefined;
  audio: readonly string[] | undefined;
}): string {
  return JSON.stringify({
    model: args.model,
    state: args.state,
    ...(args.images !== undefined ? { images: args.images } : {}),
    ...(args.audio !== undefined ? { audio: args.audio } : {}),
    questions: Object.fromEntries(args.plans.map((plan, index) => [`q${index}`, plan.wire])),
  });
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

type Read<T> = { ok: true; value: T } | { ok: false; detail: string };

/**
 * A decoded answer: Liquid's estimate, or its refusal of that question. A choice keeps the option
 * Liquid selected: that, not the largest rounded probability, is its answer.
 */
export type LiquidRead =
  | Exclude<LiquidDecisionEstimate, { kind: "choice" }>
  | (Extract<LiquidDecisionEstimate, { kind: "choice" }> & { choice: string })
  | { kind: "refused" };

function readBoolean(name: string, answer: Record<string, unknown>): Read<LiquidRead> {
  if (answer.type !== "noul") return { ok: false, detail: `answer ${name} is not a noul answer` };
  if (!isProbability(answer.noul)) {
    return { ok: false, detail: `answer ${name}: noul must be a probability from 0 to 1` };
  }
  return { ok: true, value: { kind: "boolean", probabilityTrue: answer.noul } };
}

function readChoice(
  name: string,
  answer: Record<string, unknown>,
  labels: readonly string[],
): Read<LiquidRead> {
  const { choice, probabilities, confidence } = answer;
  if (answer.type !== "choice") return { ok: false, detail: `answer ${name} is not a choice` };
  if (typeof choice !== "string" || !labels.includes(choice)) {
    return {
      ok: false,
      detail: `answer ${name}: choice ${JSON.stringify(choice)} is not an option`,
    };
  }
  if (
    !isRecord(probabilities) ||
    !sameKeys(probabilities, labels) ||
    !Object.values(probabilities).every(isProbability)
  ) {
    return {
      ok: false,
      detail: `answer ${name}: probabilities must give each option one probability from 0 to 1`,
    };
  }
  if (!isProbability(confidence)) {
    return { ok: false, detail: `answer ${name}: confidence must be a number from 0 to 1` };
  }
  return {
    ok: true,
    value: {
      kind: "choice",
      choice,
      probabilities: probabilities as Record<string, number>,
      confidence,
    },
  };
}

function readScore(
  name: string,
  answer: Record<string, unknown>,
  levels: number,
): Read<LiquidRead> {
  const { score, probabilities, confidence } = answer;
  if (answer.type !== "score") return { ok: false, detail: `answer ${name} is not a score` };
  if (typeof score !== "number" || !Number.isFinite(score) || score < 0 || score > levels - 1) {
    return { ok: false, detail: `answer ${name}: score must be from 0 to ${levels - 1}` };
  }
  const positions = Array.from({ length: levels }, (_, index) => String(index));
  if (
    !isRecord(probabilities) ||
    !sameKeys(probabilities, positions) ||
    !Object.values(probabilities).every(isProbability)
  ) {
    return {
      ok: false,
      detail: `answer ${name}: probabilities must give levels "0" to "${levels - 1}" one probability each`,
    };
  }
  if (!isProbability(confidence)) {
    return { ok: false, detail: `answer ${name}: confidence must be a number from 0 to 1` };
  }
  return {
    ok: true,
    value: {
      kind: "score",
      position: score,
      probabilities: positions.map((position) => probabilities[position] as number),
      confidence,
    },
  };
}

function readAnswer(name: string, plan: LiquidQuestionPlan, raw: unknown): Read<LiquidRead> {
  if (!isRecord(raw)) return { ok: false, detail: `answer ${name} is not an object` };
  if (raw.type === "refusal") return { ok: true, value: { kind: "refused" } };
  const { question } = plan;
  if (question.kind === "boolean") return readBoolean(name, raw);
  if (question.kind === "choice") return readChoice(name, raw, choiceLabels(question));
  return readScore(name, raw, (plan.wire.criteria as string[]).length);
}

/** A 2xx `/systemone` body, read against the questions it answers. */
export interface LiquidResponse {
  model: string;
  usage: { inputTokens: number; outputTokens: number };
  /** One read per plan, in plan order. */
  answers: LiquidRead[];
}

/** Read a 2xx `/systemone` body, or say what in it is not the documented shape. */
export function decodeLiquidResponse(
  plans: readonly LiquidQuestionPlan[],
  payload: unknown,
): Read<LiquidResponse> {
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
  const reads: LiquidRead[] = [];
  for (const [index, plan] of plans.entries()) {
    const read = readAnswer(`q${index}`, plan, answers[`q${index}`]);
    if (!read.ok) return read;
    reads.push(read.value);
  }
  return {
    ok: true,
    value: {
      model,
      usage: { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens },
      answers: reads,
    },
  };
}

/** The answer, its reason in words, and the public estimate, from a read that is not a refusal. */
export function liquidAnswer(
  question: DecisionQuestion,
  read: Exclude<LiquidRead, { kind: "refused" }>,
  booleanThreshold: number,
): { value: boolean | string | number; reason: string; estimate: LiquidDecisionEstimate } {
  if (read.kind === "boolean") {
    return {
      value: read.probabilityTrue >= booleanThreshold,
      reason: `Liquid put probability ${read.probabilityTrue} on yes; the threshold is ${booleanThreshold}`,
      estimate: read,
    };
  }
  if (read.kind === "choice") {
    const { choice, ...estimate } = read;
    return {
      value: choice,
      reason:
        `Liquid chose "${choice}" with probability ${read.probabilities[choice]} and ` +
        `confidence ${read.confidence}`,
      estimate,
    };
  }
  const estimate = read;
  const min = question.kind === "score" ? Math.ceil(question.min) : 0;
  const value = min + Math.round(estimate.position);
  return {
    value,
    reason:
      `Liquid placed the answer at ${min + estimate.position} on the scale (rounded to ${value}) ` +
      `with confidence ${estimate.confidence}`,
    estimate,
  };
}
