/**
 * Liquid AI's decision models (`d1.2`, `d1.2-ultra`) as a backend for the SDK's decision
 * questions: `evaluateLiquidDecision` answers one, `evaluateLiquidDecisions` answers many, asking
 * every question that shares a context in one request to `POST <baseUrl>/systemone`.
 *
 * Liquid's models are not chat models, which is why this is not a provider profile: a profile routes
 * `provider/model` to a chat transport, and this endpoint takes no messages and generates no text.
 * It sits beside `evaluateDecision` (a chat model) and `evaluateRerankDecision` (a reranker): the
 * same `DecisionQuestion` in, a result with the same `kind`, `value`, `reason` and `model` out, and
 * the same `DecisionRequestError` for an invalid question. Liquid returns calibrated probabilities
 * with no generated tokens, so there is no retry and no answer to repair.
 *
 * The wire is System One, which Celeris, Fastino, Levanto, Nace and SubQ also serve
 * (`native-decision.ts`); the codec, the transport and the batching are shared with them in
 * `internal/decision/system-one-*.ts`. This module keeps Liquid's options, media and errors.
 *
 * Contract: https://docs.liquid.ai/lfm/models/d1.md, read 2026-12-03.
 */

import { DecisionRequestError } from "./decision-evaluation.js";
import { decisionRequestProblem } from "./internal/decision/decision-contract.js";
import {
  planSystemOneQuestion,
  type SystemOneDialect,
  type SystemOneQuestionPlan,
} from "./internal/decision/system-one-codec.js";
import {
  callSettings,
  type MediaSpec,
  mediaProblem,
  resolveDecisionApiKey,
  sharedOptionsProblem,
} from "./internal/decision/system-one-options.js";
import {
  answerSystemOneBatch,
  answerSystemOneQuestion,
  type SystemOneAnswer,
  type SystemOneRunner,
} from "./internal/decision/system-one-run.js";
import type { SystemOneCall } from "./internal/decision/system-one-transport.js";
import { trimTrailingSlashes } from "./internal/trim-trailing-slashes.js";
import {
  LiquidDecisionError,
  type LiquidDecisionErrorKind,
  LiquidUnsupportedQuestionError,
  typedOrRethrow,
} from "./liquid-decision-errors.js";
import type { DecisionQuestion } from "./types/decision.js";
import type {
  LiquidDecisionOptions,
  LiquidDecisionResult,
  LiquidDecisionsOptions,
} from "./types/liquid-decision.js";

const DEFAULT_BASE_URL = "https://api.liquid.ai/decisions/v1";
/** `LIQUID_API_KEY` is the name Liquid's docs use; `LIQUIDAI_API_KEY` is OpenClaw's. */
const API_KEY_VARIABLES = ["LIQUID_API_KEY", "LIQUIDAI_API_KEY"] as const;

/**
 * Liquid's System One: "up to 128 questions", "Keep the entire JSON body under 4.5 MB, including
 * Base64 image data, state, and questions", and `confidence` on every choice and score answer.
 */
const LIQUID_DIALECT: SystemOneDialect = {
  displayName: "Liquid",
  positionField: "score",
  requireConfidence: true,
  readBooleanConfidence: false,
  maxQuestions: 128,
  bodyLimit: { bytes: 4_500_000, inclusive: false },
};

const IMAGES: MediaSpec = {
  field: "images",
  limit: 8,
  pattern: /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/,
  kinds: "PNG, JPEG or WebP",
};
const AUDIO: MediaSpec = {
  field: "audio",
  limit: 8,
  pattern: /^data:audio\/(?:wav|mpeg|flac|ogg);base64,[A-Za-z0-9+/]+={0,2}$/,
  kinds: "WAV, MPEG, FLAC or OGG",
};

/**
 * The outcome of one item of `evaluateLiquidDecisions`, at the item's position in the input. A
 * failed item carries the same typed error `evaluateLiquidDecision` would have thrown for it.
 *
 * @public
 */
export type LiquidDecisionBatchOutcome<Q extends DecisionQuestion = DecisionQuestion> =
  | { index: number; ok: true; result: LiquidDecisionResult<Q> }
  | { index: number; ok: false; error: LiquidDecisionErrorKind };

function optionsProblem(options: LiquidDecisionOptions): string | undefined {
  if (typeof options !== "object" || options === null) return "options are required";
  if (typeof options.model !== "string" || options.model.trim().length === 0) {
    return 'model is required, e.g. "d1.2" or "d1.2-ultra"';
  }
  return (
    sharedOptionsProblem(options) ??
    mediaProblem(options.images, IMAGES) ??
    mediaProblem(options.audio, AUDIO)
  );
}

function planOrThrow(question: DecisionQuestion): SystemOneQuestionPlan {
  const problem = decisionRequestProblem(question);
  if (problem !== undefined) throw new DecisionRequestError(problem);
  const outcome = planSystemOneQuestion(question, LIQUID_DIALECT);
  if (outcome.ok) return outcome.plan;
  // Liquid documents no option or level limit, so the dialect can only report this one.
  if (outcome.unsupported !== "score_not_integer") throw new Error(outcome.detail);
  throw new LiquidUnsupportedQuestionError(outcome.unsupported, outcome.detail);
}

/** Validate options and resolve what every request of one evaluation shares. */
function prepare(options: LiquidDecisionOptions): SystemOneRunner<LiquidDecisionErrorKind> {
  const problem = optionsProblem(options);
  if (problem !== undefined) throw new DecisionRequestError(problem);
  const apiKey = resolveDecisionApiKey({
    apiKey: options.apiKey,
    variables: API_KEY_VARIABLES,
    label: "liquid decision",
    code: "liquid_missing_api_key",
  });
  const { images, audio } = options;
  const call: SystemOneCall = {
    dialect: LIQUID_DIALECT,
    endpoint: `${trimTrailingSlashes(options.baseUrl ?? DEFAULT_BASE_URL)}/systemone`,
    model: options.model,
    headers: { authorization: `Bearer ${apiKey}` },
    secret: apiKey,
    encodeBody: (state, questions) => ({
      model: options.model,
      state,
      ...(images !== undefined ? { images } : {}),
      ...(audio !== undefined ? { audio } : {}),
      questions,
    }),
    ...callSettings(options),
    fail: (failure) => new LiquidDecisionError(failure),
  };
  return {
    call,
    plan: planOrThrow,
    requestError: (detail) => new DecisionRequestError(detail),
    typed: typedOrRethrow,
  };
}

function resultOf<Q extends DecisionQuestion>(answer: SystemOneAnswer): LiquidDecisionResult<Q> {
  // Liquid's dialect requires `confidence` on choices and scores and never reads it on a boolean,
  // so the estimate already has the public Liquid shape.
  return answer as unknown as LiquidDecisionResult<Q>;
}

/**
 * Answer one decision question with Liquid AI's decision model `options.model`.
 *
 * ```ts
 * const route = await evaluateLiquidDecision(
 *   { kind: "choice", question: "Which team should handle this ticket?", context: ticket,
 *     options: { billing: "Charges, invoices and refunds", engineering: "Bugs and crashes" } },
 *   { model: "d1.2" },
 * );
 * route.value;                 // "billing" | "engineering"
 * route.estimate.probabilities; // Liquid's distribution over both options
 * ```
 *
 * The question text is sent as Liquid's `instructions` (its `instructions` follow after a blank
 * line) and the `context` as Liquid's `state`. A boolean answers `true` when Liquid's probability of
 * yes reaches `booleanThreshold` (default 0.5). A score needs `integer: true`: its levels are the
 * whole numbers from `min` to `max`, and the value is Liquid's weighted position, rounded.
 *
 * Rejects with {@link DecisionRequestError} for an invalid question or options, or a body over
 * Liquid's 4.5 MB limit, {@link LiquidUnsupportedQuestionError} for a score without `integer: true`
 * (all before any request), `AuthenticationError` (`liquid_missing_api_key`) when no key is set,
 * and {@link LiquidDecisionError} when the request fails, the answer is not the documented shape,
 * or Liquid refuses the question.
 *
 * @public
 */
export async function evaluateLiquidDecision<const Q extends DecisionQuestion>(
  question: Q,
  options: LiquidDecisionOptions,
): Promise<LiquidDecisionResult<Q>> {
  const runner = prepare(options);
  return resultOf<Q>(await answerSystemOneQuestion(runner, question));
}

/**
 * Answer many decision questions with Liquid AI's decision model `options.model`, and get one
 * outcome per question, in input order. Questions with the same `context` are asked together, up
 * to 128 in one request, so Liquid bills that context once; at most `concurrency` requests run at a
 * time. A question that fails does not fail the batch: its outcome carries the typed error
 * {@link evaluateLiquidDecision} would have thrown for it, and a failed request fails every
 * question it carried.
 *
 * Throws {@link DecisionRequestError} for invalid options or `concurrency`, and
 * `AuthenticationError` (`liquid_missing_api_key`) when no key is set, both before any request.
 *
 * @public
 */
export async function evaluateLiquidDecisions<const Q extends DecisionQuestion>(
  questions: readonly Q[],
  options: LiquidDecisionsOptions,
): Promise<LiquidDecisionBatchOutcome<Q>[]> {
  return answerSystemOneBatch({
    questions,
    options,
    prepare,
    result: (answer) => resultOf<Q>(answer),
  });
}
