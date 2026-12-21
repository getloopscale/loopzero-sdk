/**
 * Owner: `src/` (1 of 2 importers, `liquid-decision.ts`; the other is `internal/decision/`).
 * Derived from the import graph, not declared — `tests/lint/types-name-their-owner.test.ts`
 * re-derives it.
 *
 * Types for answering decision questions with Liquid AI's decision models (`d1.2`, `d1.2-ultra`,
 * and the deprecated `d1`, `d1.1`, `d1-ultra`) through their native endpoint
 * `POST <baseUrl>/systemone`. The questions are the SDK's own `DecisionQuestion`s, the same ones
 * `evaluateDecision` and `evaluateRerankDecision` take. Runtime lives in `liquid-decision.ts`.
 *
 * Source: https://docs.liquid.ai/lfm/models/d1.md, read 2026-12-03.
 */

import type {
  DecisionBox,
  DecisionQuestion,
  DecisionQuestionBase,
  DecisionValue,
} from "./decision.js";

/** Options for `evaluateLiquidDecision` and `evaluateLiquidDecisions`. @public */
export interface LiquidDecisionOptions {
  /**
   * The decision model: `"d1.2"` (Liquid's default) or `"d1.2-ultra"`. The deprecated `"d1"`,
   * `"d1.1"` and `"d1-ultra"` still answer these question kinds. Any other id is sent as given, so
   * a model Liquid adds later works without an SDK release.
   */
  model: string;
  /** Sent as `Authorization: Bearer <apiKey>`. Absent: `LIQUID_API_KEY`, then `LIQUIDAI_API_KEY`. */
  apiKey?: string;
  /** API prefix; the request goes to `<baseUrl>/systemone`. Default `https://api.liquid.ai/decisions/v1`. */
  baseUrl?: string;
  /**
   * Smallest probability of yes that answers `true` to a boolean question, strictly between 0 and
   * 1. Default 0.5, the cut Liquid applies itself where its API turns probabilities into a list
   * (`choices`, `spans`). Liquid advises calibrating it on data from your own use.
   */
  booleanThreshold?: number;
  /**
   * Images every question sees, up to 8, as base64 `data:` URLs of PNG, JPEG or WebP. Liquid does
   * not fetch remote URLs.
   */
  images?: readonly string[];
  /** Clips every question hears, up to 8, as base64 `data:` URLs of WAV, MP3 (`audio/mpeg`), FLAC or OGG. */
  audio?: readonly string[];
  /** Milliseconds before a request is abandoned with `liquid_decision_timeout`. Default 30000, max 600000. */
  timeoutMs?: number;
  /** Cancels the request; the promise rejects with `LiquidDecisionError` (`liquid_decision_cancelled`). */
  signal?: AbortSignal;
  /** Fetch implementation. Default the global `fetch`. */
  fetch?: typeof fetch;
}

/** Options for `evaluateLiquidDecisions`: those of a single decision, plus the concurrency bound. @public */
export interface LiquidDecisionsOptions extends LiquidDecisionOptions {
  /** Most Liquid requests in flight at once. Integer from 1 to 32. Default 4. */
  concurrency?: number;
}

/** Liquid's own estimate behind a boolean answer. @public */
export interface LiquidBooleanEstimate {
  kind: "boolean";
  /** Probability that the answer is yes, from 0 to 1, as Liquid returned it. */
  probabilityTrue: number;
}

/** Liquid's own estimate behind a choice. @public */
export interface LiquidChoiceEstimate {
  kind: "choice";
  /** One probability per option label, as returned (rounded by Liquid, not renormalized here). */
  probabilities: Record<string, number>;
  /** How clear-cut the answer is, from 0 to 1, Liquid's own measure. */
  confidence: number;
}

/** Liquid's own estimate behind a score. @public */
export interface LiquidScoreEstimate {
  kind: "score";
  /**
   * The probability-weighted position on the rubric Liquid returned, from 0 (the level `min`) to
   * `max - min`. The answer `value` is `min` plus this position, rounded.
   */
  position: number;
  /** The probability of each level from `min` to `max`, in order. */
  probabilities: number[];
  /** How clear-cut the answer is, from 0 to 1, Liquid's own measure. */
  confidence: number;
}

/** Liquid's estimate behind an answer. @public */
/** Liquid's rectangle behind a box answer. @public */
export interface LiquidBoxEstimate {
  kind: "box";
  box: DecisionBox;
  /** How sure Liquid is of the rectangle, from 0 to 1. */
  confidence?: number;
  /** Liquid's probability that the target is in the image at all. */
  found?: number;
}

export type LiquidDecisionEstimate =
  | LiquidBooleanEstimate
  | LiquidChoiceEstimate
  | LiquidScoreEstimate
  | LiquidBoxEstimate;

/**
 * Liquid's answer to one decision question. `kind`, `value`, `reason` and `model` mean what they
 * mean in `DecisionResult`; `estimate` carries Liquid's probabilities, and `usage` the tokens the
 * request was billed (shared by every question asked in that request).
 *
 * @public
 */
export interface LiquidDecisionResult<Q extends DecisionQuestion = DecisionQuestion> {
  kind: Q["kind"];
  /** The answer, already checked against the question (an option label, a whole score in range). */
  value: DecisionValue<Q>;
  /** The probabilities behind the answer, in words. */
  reason: string;
  /** The model that answered, as Liquid reported it. */
  model: string;
  estimate: LiquidDecisionEstimate;
  /** Tokens of the request that answered. Liquid bills input only and reports `outputTokens` as 0. */
  usage: { inputTokens: number; outputTokens: number };
  /** The threshold a boolean answer was compared with. Absent for a choice or a score. */
  booleanThreshold?: number;
}

/**
 * A number for Liquid to estimate from `min` to `max`, such as a price, a duration or a rating on
 * a continuous scale. The question and its `instructions` go to Liquid as `instructions` and the
 * `context` as `state`, as for a decision question.
 *
 * @public
 */
export interface LiquidNumberQuestion extends DecisionQuestionBase {
  /** Lowest value the estimate can take. Finite, below `max`. */
  min: number;
  /** Highest value the estimate can take. Finite, above `min`. */
  max: number;
}

/** Liquid's estimate of a number. @public */
export interface LiquidNumberEstimate {
  /** Liquid's median estimate, from `min` to `max`. */
  value: number;
  /** The 10th and 90th percentiles of the estimate, the lower first. */
  interval: [number, number];
  /** The estimate and its interval, in words. */
  reason: string;
  /** The model that answered, as Liquid reported it. */
  model: string;
  /** Tokens of the request. Liquid bills input only and reports `outputTokens` as 0. */
  usage: { inputTokens: number; outputTokens: number };
}

/**
 * Why a decision question cannot go to Liquid:
 * - `score_not_integer`: Liquid scores on a rubric of discrete levels, so a score question needs
 *   `integer: true`; its levels are the whole numbers from `min` to `max`.
 *
 * @public
 */
export type LiquidUnsupportedReason = "score_not_integer";

/**
 * Why a Liquid decision request failed:
 * - `http_status`: Liquid answered with a non-2xx status (`statusCode`, `body`); `422` is what it
 *   documents for a question kind the chosen model does not support;
 * - `timeout`: no full response within `timeoutMs`;
 * - `network`: the request did not reach Liquid or the connection broke;
 * - `invalid_response`: the body is not the documented shape (an answer missing or extra, of the
 *   wrong kind, a label outside the options, a probability outside 0..1, a score off the rubric);
 * - `refused`: Liquid answered this question with a refusal;
 * - `cancelled`: the caller's signal aborted the request.
 *
 * @public
 */
export type LiquidDecisionFailureReason =
  | "http_status"
  | "timeout"
  | "network"
  | "invalid_response"
  | "refused"
  | "cancelled";
