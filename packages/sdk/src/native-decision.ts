/**
 * The native decision models (Celeris, Fastino, Levanto, Nace, SubQ, TypeSafe, Baseten, Perplexity,
 * HeyGen, Parallel, ScaleDown, OpenAI, the AI Gateway, Google and Vertex AI) as a backend for the
 * SDK's decision questions: `evaluateNativeDecision` answers one, `evaluateNativeDecisions` answers
 * many, asking every question that shares a context in one request to the chosen provider.
 *
 * Most of them serve System One, the wire Liquid AI serves too, so the codec, the transport and the
 * batching are the ones `evaluateLiquidDecision` uses (`internal/decision/system-one-*.ts`).
 * OpenAI, the AI Gateway, Google and Vertex AI answer on wires of their own, translated to and from
 * System One (`internal/decision/decision-wires.ts`), so every answer goes through the same checks.
 * What differs per provider (endpoint, key header, default model, limits, how images and its own
 * options go on the wire) is data in `internal/decision/native-providers.ts`. Like Liquid, these are
 * not chat models, so they are a decision backend rather than a provider profile: the same
 * `DecisionQuestion` in, a result with the same `kind`, `value`, `reason` and `model` out, and the
 * same `DecisionRequestError` for an invalid question.
 */

import { DecisionRequestError } from "./decision-evaluation.js";
import { mapWithConcurrency } from "./internal/concurrency/map-with-concurrency.js";
import { decisionRequestProblem } from "./internal/decision/decision-contract.js";
import {
  NATIVE_PROVIDERS,
  type NativeProviderSpec,
  nativeSpecFor,
  nonEmptyEnv,
} from "./internal/decision/native-providers.js";
import { answerSageImageQuestion } from "./internal/decision/sage-decision.js";
import { sageCall, sageImageProblem } from "./internal/decision/sage-run.js";
import {
  planSystemOneQuestion,
  type SystemOneQuestionPlan,
} from "./internal/decision/system-one-codec.js";
import {
  callSettings,
  concurrencyProblem,
  DEFAULT_CONCURRENCY,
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
  const { provider, store, reasoning, longContext } = options;
  if (store !== undefined && (provider !== "fastino" || typeof store !== "boolean")) {
    return 'store is a boolean that only provider "fastino" reads';
  }
  if (reasoning !== undefined && (provider !== "levanto" || !REASONING_MODES.has(reasoning))) {
    return 'reasoning is "off", "auto" or "on", and only provider "levanto" reads it';
  }
  if (longContext !== undefined && (provider !== "typesafe" || typeof longContext !== "boolean")) {
    return 'longContext is a boolean that only provider "typesafe" reads';
  }
  return vertexProblem(options) ?? imagesProblem(options);
}

const VERTEX_LOCATIONS = new Set(["global", "us", "eu"]);

/** Vertex needs a project, and serves decisions only in `global`, `us` and `eu`. */
function vertexProblem(options: NativeDecisionOptions): string | undefined {
  const { provider, project, location } = options;
  if (provider !== "vertex") {
    return project !== undefined || location !== undefined
      ? 'project and location are read only by provider "vertex"'
      : undefined;
  }
  const chosenProject = project ?? nonEmptyEnv("GOOGLE_VERTEX_PROJECT");
  if (typeof chosenProject !== "string" || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(chosenProject)) {
    return "vertex needs a Google Cloud project id: pass project, or set GOOGLE_VERTEX_PROJECT";
  }
  const chosenLocation = location ?? nonEmptyEnv("GOOGLE_VERTEX_LOCATION") ?? "global";
  return VERTEX_LOCATIONS.has(chosenLocation)
    ? undefined
    : `vertex serves decisions in global, us or eu, got ${JSON.stringify(chosenLocation)}`;
}

/** What is wrong with `images` for the chosen provider and model, or `undefined`. */
function imagesProblem(options: NativeDecisionOptions): string | undefined {
  const { provider, images } = options;
  if (images === undefined) return undefined;
  if (provider === "levanto") return levantoImageProblem(options);
  const spec = nativeSpecFor(provider, options.model ?? NATIVE_PROVIDERS[provider].defaultModel);
  if (spec.images === undefined) return `${spec.dialect.displayName} takes no images`;
  return mediaProblem(images, spec.images);
}

/** The models `/decide` answers with: it takes no model, so any other one is refused. */
const SAGE_MODELS = new Set(["levanto-sage-2", "sage-latest"]);

/** Levanto takes one image, through Sage's `/decide` (`internal/decision/sage-decision.ts`). */
function levantoImageProblem(options: NativeDecisionOptions): string | undefined {
  const { images, model } = options;
  if (!Array.isArray(images) || images.length !== 1) {
    return "Levanto takes exactly one image, as images[0]";
  }
  if (model !== undefined && !SAGE_MODELS.has(model)) {
    return `with an image Levanto answers on levanto-sage-2, so model ${JSON.stringify(model)} cannot be chosen`;
  }
  return sageImageProblem(images[0], "images[0]");
}

/** True when the request goes to Sage's `/decide` rather than to `/systemone`. */
function asksSage(options: NativeDecisionOptions): boolean {
  // Options are not validated yet: a non-object falls through to `prepare`, which rejects it.
  if (typeof options !== "object" || options === null) return false;
  return options.provider === "levanto" && options.images !== undefined;
}

/** Validate options and resolve the `/decide` call for Levanto's image questions. */
function prepareSage(
  options: NativeDecisionOptions,
): (question: DecisionQuestion) => Promise<SystemOneAnswer> {
  const problem = optionsProblem(options);
  if (problem !== undefined) throw new DecisionRequestError(problem);
  const call = sageCall(options, "levanto-sage-2");
  const { booleanThreshold } = callSettings(options);
  const image = (options.images as readonly string[])[0] as string;
  const { dialect } = NATIVE_PROVIDERS.levanto;
  return (question) =>
    answerSageImageQuestion({ call, question, image, dialect, booleanThreshold });
}

function optionsProblem(options: NativeDecisionOptions): string | undefined {
  return targetProblem(options) ?? sharedOptionsProblem(options) ?? providerOptionProblem(options);
}

function planner(
  provider: NativeDecisionProvider,
  spec: NativeProviderSpec,
  hasImages: boolean,
): (question: DecisionQuestion) => SystemOneQuestionPlan {
  return (question) => {
    const problem = decisionRequestProblem(question);
    if (problem !== undefined) throw new DecisionRequestError(problem);
    if (question.kind === "box" && spec.dialect.box === true && !hasImages) {
      throw new DecisionRequestError("a box question locates something in an image: pass images");
    }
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
  const model = options.model ?? NATIVE_PROVIDERS[provider].defaultModel;
  const spec = nativeSpecFor(provider, model);
  const apiKey = resolveDecisionApiKey({
    apiKey: options.apiKey,
    variables: spec.apiKeyVariables,
    label: `${provider} decision`,
    code: "native_decision_missing_api_key",
  });
  const decode = spec.decodePayload;
  const call: SystemOneCall = {
    dialect: spec.dialect,
    endpoint:
      spec.endpointFor?.(options) ??
      `${trimTrailingSlashes(options.baseUrl ?? spec.defaultBaseUrl)}${spec.path ?? "/systemone"}`,
    model,
    headers: { ...spec.authHeaders(apiKey), ...spec.extraHeaders?.(options) },
    secret: apiKey,
    encodeBody: (state, questions) => spec.encodeBody({ model, state, questions, options }),
    ...callSettings(options),
    ...(decode !== undefined
      ? {
          decodePayload: (payload: unknown, names: readonly string[]) =>
            decode(payload, { model, names }),
        }
      : {}),
    fail: (failure) => new NativeDecisionError({ ...failure, provider }),
  };
  return {
    call,
    plan: planner(provider, spec, options.images !== undefined),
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
 * numbers from `min` to `max`, and the value is the provider's weighted position, rounded. With
 * `provider: "levanto"` and one image, the question goes to Sage's `/decide` instead, with the
 * image as content; a choice Sage finds too close to call answers its most probable option.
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
  if (asksSage(options)) return resultOf<Q>("levanto", await prepareSage(options)(question));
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
  if (asksSage(options)) return askSageEach(questions, options);
  return answerSystemOneBatch({
    questions,
    options,
    prepare,
    result: (answer) => resultOf<Q>(options.provider, answer),
  });
}

/** Levanto's image questions, one `/decide` request each, at most `concurrency` at a time. */
async function askSageEach<const Q extends DecisionQuestion>(
  questions: readonly Q[],
  options: NativeDecisionsOptions,
): Promise<NativeDecisionBatchOutcome<Q>[]> {
  const { concurrency = DEFAULT_CONCURRENCY, ...single } = options;
  const problem = concurrencyProblem(concurrency);
  if (problem !== undefined) throw new DecisionRequestError(problem);
  const ask = prepareSage(single);
  return mapWithConcurrency(questions, concurrency, async (question, index) => {
    try {
      return { index, ok: true, result: resultOf<Q>("levanto", await ask(question)) };
    } catch (error) {
      return { index, ok: false, error: nativeTypedOrRethrow(error) };
    }
  });
}
