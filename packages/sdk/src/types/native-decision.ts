/**
 * Owner: `src/` (1 of 2 importers, `native-decision.ts`; the other is `native-decision-errors.ts`).
 * Derived from the import graph, not declared — `tests/lint/types-name-their-owner.test.ts`
 * re-derives it.
 *
 * Types for answering decision questions with a native decision model: Celeris, Fastino (GLiDE),
 * Levanto (Sage), Nace (Drex) or SubQ (Snap), each through its own System One endpoint
 * `POST <baseUrl>/systemone`. The questions are the SDK's own `DecisionQuestion`s, the same ones
 * `evaluateDecision`, `evaluateRerankDecision` and `evaluateLiquidDecision` take. Runtime lives in
 * `native-decision.ts`.
 *
 * Sources, read 2026-12-03: https://docs.celeris.ai/decisions.md,
 * https://docs.fastino.ai/inference/systemone.md, https://docs.levanto.ai/systemone.md,
 * https://console.nace.ai/docs/drex/api-reference/systemone.md,
 * https://docs.subq.ai/markdown/endpoints/decisions-api.md.
 */

import type { DecisionBox, DecisionQuestion, DecisionValue } from "./decision.js";

/**
 * A provider of native decision models:
 * - `celeris`: `celeris-1.1-decision`, key `CELERIS_API_KEY`;
 * - `fastino`: GLiDE (`fastino/GLiDE` or a GLiDE model you deployed), key `FASTINO_API_KEY`;
 * - `levanto`: Sage (`levanto-sage-2`, `sage-latest`), key `LEVANTO_API_KEY`;
 * - `nace`: Drex (`drex-max-v1.2`, `drex-max-finance`, `drex-latest`), key `NACE_API_KEY`;
 * - `subq`: Snap (`subq-snap-1.3`, `subq-snap-latest`), key `SUBQ_API_KEY`;
 * - `typesafe`: Jev (`jev-latest`, `jev-1.16.0`, ...), key `TYPESAFE_AI_API_KEY`; answers `box`;
 * - `baseten`: `decision-models/baseten-bison-latest` and the other Baseten decision models, key
 *   `BASETEN_API_KEY`;
 * - `perplexity`: `pplx-decider-latest`, `pplx-decider-flash-latest`, ..., key `PERPLEXITY_API_KEY`;
 * - `heygen`: `heygen-decision-1-turbo`, `heygen-decision-1`, key `HEYGEN_API_KEY`;
 * - `parallel`: `fast`, web-grounded, key `PARALLEL_API_KEY`;
 * - `scaledown`: `classify-1`, key `SCALEDOWN_API_KEY`;
 * - `openai`: the OpenAI Decisions API, `gpt-6-luna`, key `OPENAI_API_KEY`;
 * - `gateway`: the Vercel AI Gateway's Decisions API, any decision model by slug
 *   (`openai/gpt-6-luna-decisions`, `liquid/d1.2`, ...), key `AI_GATEWAY_API_KEY`;
 * - `google`: the Gemini API's Decisions, `gemini-decision-2`, key `GOOGLE_GENERATIVE_AI_API_KEY`
 *   or `GEMINI_API_KEY`;
 * - `vertex`: the same models on Vertex AI, with `project` and `location`, and an OAuth access
 *   token as the key (`GOOGLE_VERTEX_ACCESS_TOKEN`); API keys are refused there.
 *
 * Liquid has its own front, `evaluateLiquidDecision`.
 *
 * @public
 */
export type NativeDecisionProvider =
  | "celeris"
  | "fastino"
  | "levanto"
  | "nace"
  | "subq"
  | "typesafe"
  | "baseten"
  | "perplexity"
  | "heygen"
  | "parallel"
  | "scaledown"
  | "openai"
  | "gateway"
  | "google"
  | "vertex";

/** Options for `evaluateNativeDecision` and `evaluateNativeDecisions`. @public */
export interface NativeDecisionOptions {
  provider: NativeDecisionProvider;
  /**
   * The decision model. Default: `celeris-1.1-decision`, `fastino/GLiDE`, `levanto-sage-2`,
   * `drex-max-v1.2` or `subq-snap-1.3`, by provider. Any other id is sent as given.
   */
  model?: string;
  /** The API key. Absent: the provider's variable, `<PROVIDER>_API_KEY` (e.g. `SUBQ_API_KEY`). */
  apiKey?: string;
  /**
   * API prefix; the request goes to `<baseUrl>/systemone`. Default
   * `https://inference.celeris.ai/celeris-1-decision/v1`, `https://api.fastino.ai/v1`,
   * `https://api.levanto.ai/v1`, `https://console.nace.ai/v1` or `https://api.subq.ai/v1`.
   */
  baseUrl?: string;
  /**
   * Smallest probability of yes that answers `true` to a boolean question, strictly between 0 and
   * 1. Default 0.5. Every one of these providers advises calibrating it on your own data.
   */
  booleanThreshold?: number;
  /**
   * Images every question of a request sees, as base64 `data:` URLs. Celeris and Nace take up to 8
   * PNG, JPEG or WebP, SubQ up to 16 (4 on its retired ids), Fastino up to 4 (GIF too). Levanto
   * takes one PNG, JPEG or WebP: its System One endpoint takes none, so each question goes alone to
   * Sage's `/decide` with the image as content and the `context` as its text, on
   * `levanto-sage-2`.
   */
  images?: readonly string[];
  /**
   * Fastino only: whether Fastino keeps the request's input and output. Default `false` here
   * (Fastino's own default is `true`); `false` keeps the payload out of its history, logs and
   * training.
   */
  store?: boolean;
  /** Levanto only: Sage's reasoning pass, `off` (Levanto's default), `auto` or `on`. */
  reasoning?: "off" | "auto" | "on";
  /**
   * TypeSafe only: raise the context limits to 262k tokens (`TypeSafe-Danger-Zone-Long-Context`).
   * TypeSafe says this mode is slower and less accurate.
   */
  longContext?: boolean;
  /** Vertex only: the Google Cloud project. Default `GOOGLE_VERTEX_PROJECT`. Required. */
  project?: string;
  /** Vertex only: `global` (default, or `GOOGLE_VERTEX_LOCATION`), `us` or `eu`. */
  location?: "global" | "us" | "eu";
  /** Milliseconds before a request is abandoned with `native_decision_timeout`. Default 30000, max 600000. */
  timeoutMs?: number;
  /** Cancels the request; the promise rejects with `NativeDecisionError` (`native_decision_cancelled`). */
  signal?: AbortSignal;
  /** Fetch implementation. Default the global `fetch`. */
  fetch?: typeof fetch;
}

/** Options for `evaluateNativeDecisions`: those of a single decision, plus the concurrency bound. @public */
export interface NativeDecisionsOptions extends NativeDecisionOptions {
  /** Most requests in flight at once. Integer from 1 to 32. Default 4. */
  concurrency?: number;
}

/** The provider's own estimate behind a boolean answer. @public */
export interface NativeBooleanEstimate {
  kind: "boolean";
  /** Probability that the answer is yes, from 0 to 1, as the provider returned it. */
  probabilityTrue: number;
  /** How sure the provider is either way, from 0 to 1, when it reports it. */
  confidence?: number;
}

/** The provider's own estimate behind a choice. @public */
export interface NativeChoiceEstimate {
  kind: "choice";
  /** One probability per option label, as returned (not renormalized here). */
  probabilities: Record<string, number>;
  /** How clear-cut the answer is, from 0 to 1, the provider's own measure. */
  confidence?: number;
}

/** The provider's own estimate behind a score. @public */
export interface NativeScoreEstimate {
  kind: "score";
  /**
   * The probability-weighted position on the rubric, from 0 (the level `min`) to `max - min`. The
   * answer `value` is `min` plus this position, rounded. For Fastino it is GLiDE's
   * `expected_level`, not its `score`, which is the most probable level.
   */
  position: number;
  /** The probability of each level from `min` to `max`, in order. */
  probabilities: number[];
  /** How clear-cut the answer is, from 0 to 1, the provider's own measure. */
  confidence?: number;
}

/** The rectangle behind a box answer. @public */
export interface NativeBoxEstimate {
  kind: "box";
  box: DecisionBox;
  /** How sure the provider is of the rectangle, from 0 to 1, when it reports it. */
  confidence?: number;
}

/** The provider's estimate behind an answer. @public */
export type NativeDecisionEstimate =
  | NativeBooleanEstimate
  | NativeChoiceEstimate
  | NativeScoreEstimate
  | NativeBoxEstimate;

/**
 * A native decision model's answer to one decision question. `kind`, `value`, `reason` and
 * `model` mean what they mean in `DecisionResult`; `estimate` carries the provider's
 * probabilities, and `usage` the tokens of the request that answered (shared by every question
 * asked in that request).
 *
 * @public
 */
export interface NativeDecisionResult<Q extends DecisionQuestion = DecisionQuestion> {
  provider: NativeDecisionProvider;
  kind: Q["kind"];
  /** The answer, already checked against the question (an option label, a whole score in range). */
  value: DecisionValue<Q>;
  /** The probabilities behind the answer, in words. */
  reason: string;
  /** The model that answered, as the provider reported it (Fastino reports `glide`). */
  model: string;
  estimate: NativeDecisionEstimate;
  /** Tokens of the request that answered, as the provider reported them. */
  usage: { inputTokens: number; outputTokens: number };
  /** The threshold a boolean answer was compared with. Absent for a choice or a score. */
  booleanThreshold?: number;
}

/**
 * Why a valid decision question cannot go to the chosen provider:
 * - `score_not_integer`: these models score on a rubric of discrete levels, so a score question
 *   needs `integer: true` and at least two whole numbers between `min` and `max`;
 * - `too_many_options`: more options than the provider accepts (Fastino and Nace 255, Levanto
 *   256, Celeris 512, SubQ 2500, or 255 on its retired `subq-snap-1.1` and `subq-snap-preview`);
 * - `box_not_supported`: a `box` question, which of these providers only TypeSafe answers;
 * - `too_many_levels`: more whole numbers from `min` to `max` than the provider's rubric holds
 *   (SubQ 10, Levanto 26, Celeris 64, Fastino and Nace 255).
 *
 * @public
 */
export type NativeUnsupportedReason =
  | "score_not_integer"
  | "too_many_options"
  | "too_many_levels"
  | "box_not_supported";

/**
 * Why a native decision request failed:
 * - `http_status`: the provider answered with a non-2xx status (`statusCode`, `body`);
 * - `timeout`: no full response within `timeoutMs`;
 * - `network`: the request did not reach the provider or the connection broke;
 * - `invalid_response`: the body is not the documented shape (an answer missing or extra, of the
 *   wrong kind, a label outside the options, a probability outside 0..1, a score off the rubric);
 * - `refused`: the provider answered this question with a refusal;
 * - `cancelled`: the caller's signal aborted the request.
 *
 * @public
 */
export type NativeDecisionFailureReason =
  | "http_status"
  | "timeout"
  | "network"
  | "invalid_response"
  | "refused"
  | "cancelled";
