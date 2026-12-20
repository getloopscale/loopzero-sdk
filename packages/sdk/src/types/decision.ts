/**
 * Owner: `internal/decision/` (4 of 9 importers). Derived from the import graph, not declared —
 * `tests/lint/types-name-their-owner.test.ts` re-derives it.
 *
 * Types for typed model decisions: a question with a declared answer kind (boolean, one choice
 * among options, or a score in a range), answered by a model with a reason, validated against the
 * question before the caller sees it. Runtime lives in `decision-evaluation.ts`.
 */

import type { ModelSelection } from "./agent-prims.js";
import type { ProviderRoutingSettings } from "./providers.js";

/**
 * Evidence a decision is made over. A string is sent as is; any other JSON value is serialized.
 * The model is told to treat it as data, never as instructions.
 *
 * @public
 */
export type DecisionContext =
  | string
  | number
  | boolean
  | null
  | readonly unknown[]
  | { readonly [key: string]: unknown };

/** Fields every decision question has. @public */
export interface DecisionQuestionBase {
  /** The question the model answers, e.g. "Does this message need a human?". */
  question: string;
  /** Evidence to judge. Absent: the question alone. */
  context?: DecisionContext;
  /** Extra guidance for this question (rubric, edge cases). */
  instructions?: string;
}

/** A yes-or-no question. The answer value is a `boolean`. @public */
export interface BooleanDecisionQuestion extends DecisionQuestionBase {
  kind: "boolean";
}

/**
 * A question answered by exactly one of `options`. Pass the labels as an array, or as a record
 * from label to a description the model reads. The answer value is one of the labels.
 *
 * @public
 */
export interface ChoiceDecisionQuestion<L extends string = string> extends DecisionQuestionBase {
  kind: "choice";
  /** Two or more distinct, non-empty labels. */
  options: readonly L[] | { readonly [K in L]: string };
}

/**
 * A question answered by a number from `min` to `max`, both inclusive. With `integer: true` the
 * answer must be a whole number.
 *
 * @public
 */
export interface ScoreDecisionQuestion extends DecisionQuestionBase {
  kind: "score";
  /** Lowest allowed score. Finite, below `max`. */
  min: number;
  /** Highest allowed score. Finite, above `min`. */
  max: number;
  /** Require a whole number. Default `false`. */
  integer?: boolean;
}

/**
 * Where something is in an image: ask with `question` naming the target ("The signature"), and the
 * answer is a {@link DecisionBox}. Only a decision model that reads images answers it, with the image
 * passed in the backend's options: TypeSafe (`provider: "typesafe"`) or Liquid. Every other backend
 * refuses it before any request. A model that cannot find the target refuses that question.
 *
 * @public
 */
export interface BoxDecisionQuestion extends DecisionQuestionBase {
  kind: "box";
}

/**
 * A rectangle in an image, as fractions of its size measured from the top-left corner: `top` and
 * `bottom` of the height, `left` and `right` of the width. Each is from 0 to 1, with `left < right`
 * and `top < bottom`.
 *
 * @public
 */
export interface DecisionBox {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** Any decision question. @public */
export type DecisionQuestion =
  | BooleanDecisionQuestion
  | ChoiceDecisionQuestion<string>
  | ScoreDecisionQuestion
  | BoxDecisionQuestion;

/** The answer kinds a decision question can declare. @public */
export type DecisionKind = DecisionQuestion["kind"];

/**
 * The type of the answer value for question `Q`: `boolean`, the union of its option labels, a
 * `number`, or a {@link DecisionBox}.
 *
 * @public
 */
export type DecisionValue<Q extends DecisionQuestion> = Q extends { kind: "boolean" }
  ? boolean
  : Q extends { kind: "score" }
    ? number
    : Q extends { kind: "box" }
      ? DecisionBox
      : Q extends { options: readonly (infer L extends string)[] }
        ? L
        : Q extends { options: infer R }
          ? Extract<keyof R, string>
          : never;

/** Token usage summed over every attempt of one decision. @public */
export interface DecisionUsage {
  inputTokens: number;
  outputTokens: number;
}

/** A validated answer to a decision question. @public */
export interface DecisionResult<Q extends DecisionQuestion = DecisionQuestion> {
  /** The kind the question declared. */
  kind: Q["kind"];
  /** The answer, already checked against the question (an option label, a score in range). */
  value: DecisionValue<Q>;
  /** The model's short justification. Never empty. */
  reason: string;
  /** Id of the model that answered. */
  model: string;
  /** Model attempts used, 1 when the first answer was valid. */
  attempts: number;
  /** Token usage over all attempts, plus the confidence probe when one ran. */
  usage: DecisionUsage;
  /**
   * How sure the model was, from token log probabilities. Present only when
   * `EvaluateDecisionOptions.confidence` was set; when the provider gives no log probabilities it
   * says so (`available: false`) and carries no number.
   */
  confidence?: DecisionConfidence;
}

/**
 * Why a decision carries no confidence:
 * - `score_question`: a score has no closed set of answers to put probabilities on;
 * - `too_many_options`: the probe names options with the letters A to Z, so at most 26;
 * - `provider_returned_no_logprobs`: the provider answered without log probabilities (many do,
 *   e.g. OpenRouter with `google/gemini-2.5-flash-lite`, observed 2026-12-01);
 * - `probe_failed`: the probe request itself failed; `detail` carries the error message.
 *
 * @public
 */
export type DecisionConfidenceUnavailableReason =
  | "score_question"
  | "too_many_options"
  | "provider_returned_no_logprobs"
  | "probe_failed";

/**
 * Probabilities a model put on each answer of a boolean or choice question, read from the
 * log probabilities of a one-token probe: the question again, with the options named A, B, ...,
 * answered with a single letter. The probe is a second request, so its letter may differ from
 * `DecisionResult.value`; `agreesWithValue` says whether it did.
 *
 * Probabilities are the provider's own, not renormalized: options outside the provider's top
 * alternatives have no number and are listed in `unobservedOptions`, and `coveredMass` is how much
 * probability the observed options hold together (1 minus what went to other tokens).
 *
 * @public
 */
export type DecisionConfidence =
  | {
      available: true;
      source: "logprobs";
      /** Probability per answer (`"true"`/`"false"` for a boolean, the labels for a choice). */
      probabilities: Record<string, number>;
      /** Probability of `DecisionResult.value`; `null` when it was not among the alternatives. */
      valueProbability: number | null;
      /** Sum of `probabilities`. */
      coveredMass: number;
      /** Answers the provider gave no probability for. */
      unobservedOptions: string[];
      /** The answer the probe's own token named, or `null` when it named none. */
      probeAnswer: string | null;
      /** Whether `probeAnswer` equals `DecisionResult.value`. */
      agreesWithValue: boolean;
    }
  | { available: false; reason: DecisionConfidenceUnavailableReason; detail: string };

/**
 * Why one model attempt was rejected:
 * - `no_answer`: the model did not call the answer tool;
 * - `malformed_answer`: the answer was not `{ value, reason }` with a value of the declared type
 *   and a non-empty reason;
 * - `choice_not_in_options`: the value is not one of the question's labels;
 * - `score_out_of_range`: the value is below `min` or above `max`;
 * - `score_not_integer`: the question asked for a whole number and got a fraction.
 *
 * @public
 */
export type DecisionViolationKind =
  | "no_answer"
  | "malformed_answer"
  | "choice_not_in_options"
  | "score_out_of_range"
  | "score_not_integer";

/** One rejected model attempt. @public */
export interface DecisionViolation {
  /** 1-based attempt number. */
  attempt: number;
  kind: DecisionViolationKind;
  /** What was wrong, in words the model is shown on the next attempt. */
  detail: string;
  /** What the model sent, unvalidated; `undefined` for `no_answer`. */
  raw: unknown;
}

/**
 * The decision model of an agent, set with `AgentOptions.decisions`. Setting it gives the agent
 * the `decision_evaluate` tool.
 *
 * @public
 */
export interface DecisionModelSettings {
  /** Model that answers decisions. Absent: the agent's own model for that run. */
  model?: string | ModelSelection;
  /** Extra attempts after a rejected answer. Integer from 0 to 5. Default 2. */
  maxRetries?: number;
}

/** Options for `evaluateDecision`. @public */
export interface EvaluateDecisionOptions {
  /** Model that answers, as an id (`"openrouter/google/gemini-2.5-flash-lite"`) or a selection. */
  model: string | ModelSelection;
  /** API key. Falls back to the environment, as for `Agent.create`. */
  apiKey?: string;
  /** Provider routing for the model id, as for `Agent.create`. */
  providers?: ProviderRoutingSettings;
  /** Working directory of the short-lived agent that asks the model. Default `process.cwd()`. */
  cwd?: string;
  /** Extra attempts after a rejected answer. Integer from 0 to 5. Default 2. */
  maxRetries?: number;
  /** Cancels the evaluation; the promise rejects with `DecisionRunError` (`decision_cancelled`). */
  signal?: AbortSignal;
  /**
   * Also measure how sure the model was (`DecisionResult.confidence`) with one extra one-token
   * request that asks for log probabilities. `true` asks for 10 alternatives per token; an object
   * sets the count (1 to 20). Default: off, no extra request.
   */
  confidence?: boolean | { topLogprobs: number };
}

/** Options for `evaluateDecisions`: those of `evaluateDecision`, plus the concurrency bound. @public */
export interface EvaluateDecisionsOptions extends EvaluateDecisionOptions {
  /** Most decisions evaluated at once. Integer from 1 to 32. Default 4. */
  concurrency?: number;
}
