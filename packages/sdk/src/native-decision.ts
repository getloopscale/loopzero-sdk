/**
 * The native decision models of Celeris, Fastino (GLiDE), Levanto (Sage), Nace (Drex) and SubQ
 * (Snap) as a backend for the SDK's decision questions: `evaluateNativeDecision` answers one,
 * `evaluateNativeDecisions` answers many, asking every question that shares a context in one
 * request to the chosen provider's `POST <baseUrl>/systemone`.
 *
 * All five serve System One, the wire Liquid AI serves too, so the codec, the transport and the
 * batching are the ones `evaluateLiquidDecision` uses (`internal/decision/system-one-*.ts`). What
 * differs per provider (base URL, key header, default model, limits, how images and its own options
 * go on the wire) is data in `internal/decision/native-providers.ts`. Like Liquid, these are not
 * chat models, so they are a decision backend rather than a provider profile: the same
 * `DecisionQuestion` in, a result with the same `kind`, `value`, `reason` and `model` out, and the
 * same `DecisionRequestError` for an invalid question.
 */

import { DecisionRequestError } from "./decision-evaluation.js";
import { decisionRequestProblem } from "./internal/decision/decision-contract.js";
import { NATIVE_PROVIDERS, type NativeProviderSpec } from "./internal/decision/native-providers.js";
import {
  planSystemOneQuestion,
  type SystemOneQuestionPlan,
} from "./internal/decision/system-one-codec.js";
import {
  callSettings,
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
  NativeDecisionError,
  type NativeDecisionErrorKind,
  NativeUnsupportedQuestionError,
  nativeTypedOrRethrow,
} from "./native-decision-errors.js";
import type { DecisionQuestion } from "./types/decision.js";
import type {
  NativeDecisionOptions,
  NativeDecisionProvider,
  NativeDecisionResult,
  NativeDecisionsOptions,
} from "./types/native-decision.js";

/**
 * The outcome of one item of `evaluateNativeDecisions`, at the item's position in the input. A
 * failed item carries the same typed error `evaluateNativeDecision` would have thrown for it.
 *
 * @public
 */
export type NativeDecisionBatchOutcome<Q extends DecisionQuestion = DecisionQuestion> =
  | { index: number; ok: true; result: NativeDecisionResult<Q> }
  | { index: number; ok: false; error: NativeDecisionErrorKind };

const REASONING_MODES = new Set(["off", "auto", "on"]);

function targetProblem(options: NativeDecisionOptions): string | undefined {
  if (typeof options !== "object" || options === null) return "options are required";
  if (!Object.hasOwn(NATIVE_PROVIDERS, options.provider)) {
    const names = Object.keys(NATIVE_PROVIDERS).join(", ");
    return `provider must be one of ${names}, got ${JSON.stringify(options.provider)}`;
  }
  const { model } = options;
  if (model !== undefined && (typeof model !== "string" || model.trim().length === 0)) {
    return "model must be a non-empty string when given";
  }
  return undefined;
}

/** Options that only one provider reads are refused elsewhere, so a typo never goes unnoticed. */
function providerOptionProblem(options: NativeDecisionOptions): string | undefined {
  const { provider, store, reasoning, images } = options;
  if (store !== undefined && (provider !== "fastino" || typeof store !== "boolean")) {
    return 'store is a boolean that only provider "fastino" reads';
  }
  if (reasoning !== undefined && (provider !== "levanto" || !REASONING_MODES.has(reasoning))) {
    return 'reasoning is "off", "auto" or "on", and only provider "levanto" reads it';
  }
  const spec = NATIVE_PROVIDERS[provider];
  if (images !== undefined && spec.images === undefined) {
    return `${spec.dialect.displayName}'s System One endpoint takes no images`;
  }
  return spec.images === undefined ? undefined : mediaProblem(images, spec.images);
}

function optionsProblem(options: NativeDecisionOptions): string | undefined {
  return targetProblem(options) ?? sharedOptionsProblem(options) ?? providerOptionProblem(options);
}

function planner(
  provider: NativeDecisionProvider,
  spec: NativeProviderSpec,
): (question: DecisionQuestion) => SystemOneQuestionPlan {
  return (question) => {
    const problem = decisionRequestProblem(question);
    if (problem !== undefined) throw new DecisionRequestError(problem);
    const outcome = planSystemOneQuestion(question, spec.dialect);
    if (outcome.ok) return outcome.plan;
    throw new NativeUnsupportedQuestionError(provider, outcome.unsupported, outcome.detail);
  };
}

/** Validate options and resolve what every request of one evaluation shares. */
function prepare(options: NativeDecisionOptions): SystemOneRunner<NativeDecisionErrorKind> {
  const problem = optionsProblem(options);
  if (problem !== undefined) throw new DecisionRequestError(problem);
  const { provider } = options;
  const spec = NATIVE_PROVIDERS[provider];
  const apiKey = resolveDecisionApiKey({
    apiKey: options.apiKey,
    variables: spec.apiKeyVariables,
    label: `${provider} decision`,
    code: "native_decision_missing_api_key",
  });
  const model = options.model ?? spec.defaultModel;
  const call: SystemOneCall = {
    dialect: spec.dialect,
    endpoint: `${trimTrailingSlashes(options.baseUrl ?? spec.defaultBaseUrl)}/systemone`,
    model,
    headers: spec.authHeaders(apiKey),
    secret: apiKey,
    encodeBody: (state, questions) => spec.encodeBody({ model, state, questions, options }),
    ...callSettings(options),
    fail: (failure) => new NativeDecisionError({ ...failure, provider }),
  };
  return {
    call,
    plan: planner(provider, spec),
    requestError: (detail) => new DecisionRequestError(detail),
    typed: nativeTypedOrRethrow,
  };
}

function resultOf<Q extends DecisionQuestion>(
  provider: NativeDecisionProvider,
  answer: SystemOneAnswer,
): NativeDecisionResult<Q> {
  // The runner checked `value` against the question it answers, so it is that question's value.
  return { provider, ...answer } as NativeDecisionResult<Q>;
}

/**
 * Answer one decision question with a native decision model.
 *
 * ```ts
 * const urgent = await evaluateNativeDecision(
 *   { kind: "boolean", question: "Does this ticket need a human today?", context: ticket },
 *   { provider: "subq" },
 * );
 * urgent.value;                     // true or false
 * urgent.estimate.probabilityTrue;  // SubQ's probability of yes
 * ```
 *
 * The question text is sent as the wire `instructions` (its `instructions` follow after a blank
 * line) and the `context` as the `state`. A boolean answers `true` when the probability of yes
 * reaches `booleanThreshold` (default 0.5). A score needs `integer: true`: its levels are the whole
 * numbers from `min` to `max`, and the value is the provider's weighted position, rounded.
 *
 * Rejects with {@link DecisionRequestError} for an invalid question or options, or a body over the
 * provider's limit, {@link NativeUnsupportedQuestionError} for a question the provider's limits
 * leave out (all before any request), `AuthenticationError` (`native_decision_missing_api_key`)
 * when no key is set, and {@link NativeDecisionError} when the request fails, the answer is not
 * the documented shape, or the provider refuses the question.
 *
 * @public
 */
export async function evaluateNativeDecision<const Q extends DecisionQuestion>(
  question: Q,
  options: NativeDecisionOptions,
): Promise<NativeDecisionResult<Q>> {
  const runner = prepare(options);
  return resultOf<Q>(options.provider, await answerSystemOneQuestion(runner, question));
}

/**
 * Answer many decision questions with a native decision model, and get one outcome per question,
 * in input order. Questions with the same `context` are asked together, as many in one request as
 * the provider allows (Levanto 64, Fastino and SubQ 256, Celeris and Nace 512), so the provider
 * reads that context once; at most `concurrency` requests run at a time. A question that fails
 * does not fail the batch: its outcome carries the typed error {@link evaluateNativeDecision}
 * would have thrown for it, and a failed request fails every question it carried.
 *
 * Throws {@link DecisionRequestError} for invalid options or `concurrency`, and
 * `AuthenticationError` (`native_decision_missing_api_key`) when no key is set, both before any
 * request.
 *
 * @public
 */
export async function evaluateNativeDecisions<const Q extends DecisionQuestion>(
  questions: readonly Q[],
  options: NativeDecisionsOptions,
): Promise<NativeDecisionBatchOutcome<Q>[]> {
  return answerSystemOneBatch({
    questions,
    options,
    prepare,
    result: (answer) => resultOf<Q>(options.provider, answer),
  });
}
