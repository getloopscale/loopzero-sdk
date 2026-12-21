/**
 * The pure half of a rerank decision: mapping a decision question onto one `/rerank` call (a query
 * and its documents), writing the request body for a protocol, reading the scores back, and turning
 * them into an answer. No I/O, so every rule here is unit-testable without a server.
 *
 * Mapping (the same one OpenClaw's bundled rerank decision provider uses, read from
 * `extensions/rerank/decision-codec.ts` at openclaw/openclaw 963ef4ea9, 2026-12-01):
 * - boolean: query = the context; one document = the instructions, or the question text when
 *   there are none. `true` when the document's score reaches the caller's threshold.
 * - choice: query = the context, or the question text when there is no context; one document per
 *   option (its description, or the label). The best-scored option wins; a tie goes to the option
 *   declared first.
 *
 * Internal module, not part of the public API.
 */

import type { DecisionQuestion } from "../../types/decision.js";
import type {
  RerankDecisionQuestion,
  RerankProtocol,
  RerankUnsupportedReason,
} from "../../types/rerank-decision.js";
import { choiceLabels, contextText, textOnlyProblem } from "./decision-contract.js";

/** One `/rerank` call, and the option label behind each document (`null` for a boolean). */
export interface RerankPlan {
  query: string;
  documents: string[];
  labels: string[] | null;
}

/** Outcome of mapping a question onto a rerank call. */
export type RerankPlanOutcome =
  | { ok: true; plan: RerankPlan }
  | { ok: false; unsupported: RerankUnsupportedReason; detail: string }
  | { ok: false; unsupported: null; detail: string };

/** Map `question` onto one rerank call, or say why it cannot be. */
export function planRerankCall(question: DecisionQuestion): RerankPlanOutcome {
  const textOnly = textOnlyProblem(question);
  if (textOnly !== undefined) return { ok: false, unsupported: null, detail: textOnly };
  if (question.kind === "box" || question.kind === "score") {
    return {
      ok: false,
      unsupported: "score_question",
      detail: "a reranker ranks documents and cannot answer a score question",
    };
  }
  const context = contextText(question.context);
  return question.kind === "boolean"
    ? planBoolean(question, context)
    : planChoice(question, context);
}

function planBoolean(
  question: Extract<DecisionQuestion, { kind: "boolean" }>,
  context: string | undefined,
): RerankPlanOutcome {
  if (context === undefined || context.trim().length === 0) {
    return {
      ok: false,
      unsupported: null,
      detail: "a boolean rerank decision needs a non-empty context to use as the query",
    };
  }
  const documents = [question.instructions ?? question.question];
  return { ok: true, plan: { query: context, documents, labels: null } };
}

function planChoice(
  question: Extract<DecisionQuestion, { kind: "choice" }>,
  context: string | undefined,
): RerankPlanOutcome {
  if (question.instructions !== undefined) {
    return {
      ok: false,
      unsupported: "choice_instructions",
      detail: "a reranker cannot follow instructions on a choice question; remove them",
    };
  }
  const labels = choiceLabels(question);
  const descriptions = Array.isArray(question.options)
    ? labels
    : labels.map((label) => (question.options as Record<string, string>)[label] as string);
  const query = context !== undefined && context.trim().length > 0 ? context : question.question;
  return { ok: true, plan: { query, documents: descriptions, labels } };
}

/** The JSON body of a `/rerank` request in `protocol`'s shape. */
export function rerankRequestBody(
  protocol: RerankProtocol,
  model: string | undefined,
  plan: RerankPlan,
): Record<string, unknown> {
  if (protocol === "tei") {
    // raw_scores: false makes TEI apply the sigmoid, so every score is in 0..1.
    return { query: plan.query, texts: plan.documents, raw_scores: false };
  }
  return { model, query: plan.query, documents: plan.documents };
}

/** Outcome of reading a `/rerank` response body. */
export type RerankScoresOutcome = { ok: true; scores: number[] } | { ok: false; detail: string };

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

function protocolRows(protocol: RerankProtocol, payload: unknown): unknown[] | string {
  if (protocol === "tei") {
    return Array.isArray(payload) ? payload : "expected a JSON array of { index, score }";
  }
  const results = field(payload, "results");
  if (Array.isArray(results)) return results;
  const data = field(payload, "data");
  if (Array.isArray(data)) return data;
  return "expected an object with a results[] or data[] array of { index, relevance_score }";
}

/** One response row as `{ index, score }`, or what is wrong with it. */
function readRow(
  row: unknown,
  scoreKey: string,
  count: number,
): { index: number; score: number } | string {
  const index = field(row, "index");
  const score = field(row, scoreKey);
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= count) {
    return `row index ${JSON.stringify(index)} is not in 0..${count - 1}`;
  }
  if (typeof score !== "number" || !Number.isFinite(score)) {
    return `${scoreKey} of index ${index} is not a finite number`;
  }
  if (score < 0 || score > 1) {
    return (
      `${scoreKey} ${score} of index ${index} is outside 0..1; the server returns raw ` +
      "logits, configure it to return relevance probabilities"
    );
  }
  return { index, score };
}

/**
 * Scores aligned with the request's documents. Every document must be scored exactly once, with a
 * finite number in 0..1: a raw logit is refused rather than squashed, because rescaling here would
 * hide that the server is configured differently from what the caller's threshold assumes.
 */
export function readRerankScores(
  protocol: RerankProtocol,
  payload: unknown,
  count: number,
): RerankScoresOutcome {
  const rows = protocolRows(protocol, payload);
  if (typeof rows === "string") return { ok: false, detail: rows };
  if (rows.length !== count) {
    return { ok: false, detail: `expected ${count} scored document(s), got ${rows.length}` };
  }
  const scoreKey = protocol === "tei" ? "score" : "relevance_score";
  const scores: (number | undefined)[] = new Array(count).fill(undefined);
  for (const row of rows) {
    const read = readRow(row, scoreKey, count);
    if (typeof read === "string") return { ok: false, detail: read };
    if (scores[read.index] !== undefined) {
      return { ok: false, detail: `index ${read.index} scored twice` };
    }
    scores[read.index] = read.score;
  }
  return { ok: true, scores: scores as number[] };
}

/** The answer a set of scores gives to `question`. */
export interface RerankAnswer {
  value: boolean | string;
  reason: string;
  scores: Record<string, number>;
}

/** Turn the scores of `plan`'s documents into the answer to `question`. */
export function rerankAnswer(
  question: RerankDecisionQuestion,
  plan: RerankPlan,
  scores: readonly number[],
  booleanThreshold: number | undefined,
): RerankAnswer {
  if (question.kind === "boolean" || plan.labels === null) {
    if (booleanThreshold === undefined) throw new Error("a boolean answer needs its threshold");
    const relevance = scores[0] as number;
    const value = relevance >= booleanThreshold;
    const comparison = value ? ">=" : "<";
    return {
      value,
      reason: `relevance ${relevance} ${comparison} threshold ${booleanThreshold}`,
      scores: { relevance },
    };
  }
  const labels = plan.labels;
  let best = 0;
  for (let i = 1; i < labels.length; i += 1) {
    if ((scores[i] as number) > (scores[best] as number)) best = i;
  }
  // fromEntries defines own properties, so a label such as "__proto__" stays a plain key.
  const record = Object.fromEntries(labels.map((label, i) => [label, scores[i] as number]));
  const ranked = labels
    .map((label, i) => ({ label, score: scores[i] as number }))
    .sort((a, b) => b.score - a.score)
    .map(({ label, score }) => `${label} ${score}`);
  const tied = labels.filter((_, i) => scores[i] === scores[best]).length > 1;
  const winner = labels[best] as string;
  return {
    value: winner,
    reason:
      `"${winner}" has the highest relevance of ${labels.length} options` +
      `${tied ? " (tied; the first declared wins)" : ""}: ${ranked.join(", ")}`,
    scores: record,
  };
}
