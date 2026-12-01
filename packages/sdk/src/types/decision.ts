/**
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

/** Any decision question. @public */
export type DecisionQuestion =
  | BooleanDecisionQuestion
  | ChoiceDecisionQuestion<string>
  | ScoreDecisionQuestion;

/** The answer kinds a decision question can declare. @public */
export type DecisionKind = DecisionQuestion["kind"];

/**
 * The type of the answer value for question `Q`: `boolean`, the union of its option labels, or
 * `number`.
 *
 * @public
 */
export type DecisionValue<Q extends DecisionQuestion> = Q extends { kind: "boolean" }
  ? boolean
  : Q extends { kind: "score" }
    ? number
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
  /** Token usage over all attempts. */
  usage: DecisionUsage;
}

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
}
