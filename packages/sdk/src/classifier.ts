/**
 * `Classifier`: a named set of typed decision questions asked together about one state, answered
 * by a decision backend (a chat model, a native decision model or Liquid), and returned as one
 * typed answer per question name. Code reads the answers and applies its own policy; nothing here
 * acts on them.
 *
 * Built on the decision family of this sub-path: the questions are `DecisionQuestion`s without a
 * `context`, and the state passed to `decide` becomes the context of every one of them.
 */

import { DecisionRequestError, evaluateDecisions } from "./decision-evaluation.js";
import { LoopZeroAgentError } from "./errors-base.js";
import { decisionRequestProblem } from "./internal/decision/decision-contract.js";
import { getTracer, noopSpan, type SpanLike } from "./internal/telemetry/tracer-loader.js";
import { evaluateLiquidDecisions } from "./liquid-decision.js";
import { evaluateNativeDecisions } from "./native-decision.js";
import type {
  DecisionBox,
  DecisionContext,
  DecisionQuestion,
  DecisionValue,
  EvaluateDecisionsOptions,
} from "./types/decision.js";
import type { LiquidDecisionEstimate, LiquidDecisionsOptions } from "./types/liquid-decision.js";
import type { NativeDecisionEstimate, NativeDecisionsOptions } from "./types/native-decision.js";

/** A question of a classifier: a decision question whose context is the state given to `decide`. @public */
export type ClassifierQuestion = DecisionQuestion extends infer Q
  ? Q extends DecisionQuestion
    ? Omit<Q, "context">
    : never
  : never;

/** The questions of a classifier, by name. The names become the keys of `answers`. @public */
export type ClassifierQuestions = { readonly [name: string]: ClassifierQuestion };

/** Token usage of one `decide` call. @public */
export interface ClassifierUsage {
  inputTokens: number;
  outputTokens: number;
}

/**
 * The answer to one question. A `refusal` is the backend declining that question (a native decision
 * model can); the other questions of the same call keep their answers. Check `type` before reading
 * `value`.
 *
 * @public
 */
export type ClassifierAnswer<Q extends ClassifierQuestion = ClassifierQuestion> =
  | {
      type: "answer";
      /** The answer, checked against the question: a boolean, one of the labels, or a score. */
      value: DecisionValue<Q & DecisionQuestion>;
      /** The backend's justification, or its probabilities in words. */
      reason: string;
      /**
       * Probability per possible answer, when the backend reports them: `"true"` and `"false"`
       * for a boolean, the labels for a choice, each whole score for a score. Absent otherwise.
       */
      probabilities?: Readonly<Record<string, number>>;
      /** The model that answered. */
      model: string;
    }
  | { type: "refusal"; reason: string; model: string };

/** The answers of a classifier with questions `QS`, by question name. @public */
export type ClassifierAnswers<QS extends ClassifierQuestions> = {
  readonly [K in keyof QS]: ClassifierAnswer<QS[K]>;
};

/** What `Classifier.decide` resolves with. @public */
export interface ClassifierResult<QS extends ClassifierQuestions> {
  classifierId: string;
  answers: ClassifierAnswers<QS>;
  usage: ClassifierUsage;
  /** Wall time of the call, retries included. */
  durationMs: number;
}

/** Options of `Classifier.decide`. @public */
export interface ClassifierDecideOptions {
  /** What the questions are about. A string is sent as is; any other JSON value is serialized. */
  state: DecisionContext;
  /** Cancels the call; it rejects with a {@link ClassifierError} whose cause says so. */
  signal?: AbortSignal;
}

/** An answer value: a boolean, an option label, a score or a box. @public */
export type ClassifierValue = boolean | string | number | DecisionBox;

/** One backend outcome, at the position of its question. @public */
export type ClassifierBackendOutcome =
  | {
      ok: true;
      value: ClassifierValue;
      reason: string;
      model: string;
      probabilities?: Readonly<Record<string, number>>;
      usage: ClassifierUsage;
    }
  | { ok: false; refused: boolean; error: Error };

/**
 * What answers a classifier's questions. Use one of the factories on {@link ClassifierBackend}, or
 * implement it to plug in another model.
 *
 * @public
 */
export interface ClassifierBackend {
  /** The model's id, for tracing and audit records. */
  readonly model: string;
  /**
   * `true` when one request answers every question and each outcome repeats that request's usage
   * (the native and Liquid backends). The classifier then counts it once instead of adding it up.
   */
  readonly sharedUsage?: boolean;
  /** Answer every question, one outcome per question in the same order. */
  answer(
    questions: readonly DecisionQuestion[],
    signal: AbortSignal | undefined,
  ): Promise<readonly ClassifierBackendOutcome[]>;
}

type SystemOneEstimate = NativeDecisionEstimate | LiquidDecisionEstimate;

function estimateProbabilities(
  estimate: SystemOneEstimate,
  question: DecisionQuestion,
): Record<string, number> | undefined {
  if (estimate.kind === "box") return undefined;
  if (estimate.kind === "boolean") {
    return { true: estimate.probabilityTrue, false: 1 - estimate.probabilityTrue };
  }
  if (estimate.kind === "choice") return { ...estimate.probabilities };
  const min = question.kind === "score" ? Math.ceil(question.min) : 0;
  return Object.fromEntries(estimate.probabilities.map((p, i) => [String(min + i), p]));
}

function optionalProbabilities(probabilities: Record<string, number> | undefined): {
  probabilities?: Record<string, number>;
} {
  return probabilities === undefined ? {} : { probabilities };
}

interface SystemOneOutcome {
  ok: boolean;
  result?: {
    value: unknown;
    reason: string;
    model: string;
    estimate: SystemOneEstimate;
    usage: ClassifierUsage;
  };
  error?: Error & { reason?: string };
}

function fromSystemOne(
  outcome: SystemOneOutcome,
  question: DecisionQuestion,
): ClassifierBackendOutcome {
  if (outcome.ok && outcome.result !== undefined) {
    const { value, reason, model, estimate, usage } = outcome.result;
    return {
      ok: true,
      value: value as ClassifierValue,
      reason,
      model,
      ...optionalProbabilities(estimateProbabilities(estimate, question)),
      usage: { ...usage },
    };
  }
  const error: Error & { reason?: string } =
    outcome.error ?? new Error("the backend returned no result and no error");
  return { ok: false, refused: error.reason === "refused", error };
}

/**
 * Factories for the decision backends this SDK ships.
 *
 * @public
 */
export const ClassifierBackend = {
  /**
   * A chat model, through `evaluateDecisions`: one forced-tool call per question. With
   * `confidence` set, boolean and choice answers carry the probabilities of a log-probability probe.
   */
  chat(options: Omit<EvaluateDecisionsOptions, "signal">): ClassifierBackend {
    const model = typeof options.model === "string" ? options.model : options.model.id;
    return {
      model,
      async answer(questions, signal) {
        const outcomes = await evaluateDecisions(questions, {
          ...options,
          ...(signal !== undefined ? { signal } : {}),
        });
        return outcomes.map((outcome) => {
          if (!outcome.ok) return { ok: false, refused: false, error: outcome.error };
          const { value, reason, model: answeredBy, usage, confidence } = outcome.result;
          return {
            ok: true,
            value: value as ClassifierValue,
            reason,
            model: answeredBy,
            ...(confidence?.available === true
              ? { probabilities: { ...confidence.probabilities } }
              : {}),
            usage: { ...usage },
          };
        });
      },
    };
  },

  /** A native decision model (Celeris, Fastino, Levanto, Nace or SubQ), with its probabilities. */
  native(options: Omit<NativeDecisionsOptions, "signal">): ClassifierBackend {
    return {
      model: options.model ?? `${options.provider} default`,
      sharedUsage: true,
      async answer(questions, signal) {
        const outcomes = await evaluateNativeDecisions(questions, {
          ...options,
          ...(signal !== undefined ? { signal } : {}),
        });
        return outcomes.map((o, i) => fromSystemOne(o, questions[i] as DecisionQuestion));
      },
    };
  },

  /** Liquid AI's decision models, with their probabilities. */
  liquid(options: Omit<LiquidDecisionsOptions, "signal">): ClassifierBackend {
    return {
      model: options.model ?? "liquid default",
      sharedUsage: true,
      async answer(questions, signal) {
        const outcomes = await evaluateLiquidDecisions(questions, {
          ...options,
          ...(signal !== undefined ? { signal } : {}),
        });
        return outcomes.map((o, i) => fromSystemOne(o, questions[i] as DecisionQuestion));
      },
    };
  },
} as const;

/** One question that got no answer, in a {@link ClassifierError}. @public */
export interface ClassifierFailure {
  question: string;
  error: Error;
}

/**
 * A `decide` call got no valid answer to at least one question: the backend failed, the answer did
 * not fit the question, or the call was cancelled. A refusal is not a failure. No partial answers
 * are returned. Code `classifier_failed`, or `classifier_cancelled` when the signal aborted.
 *
 * @public
 */
export class ClassifierError extends LoopZeroAgentError {
  override readonly name: string = "ClassifierError";
  constructor(
    readonly classifierId: string,
    readonly failures: readonly ClassifierFailure[],
    cancelled: boolean,
  ) {
    const first = failures[0];
    super(
      `classifier "${classifierId}" got no answer to ${failures.length} question(s)` +
        (first !== undefined ? `; "${first.question}": ${first.error.message}` : ""),
      {
        code: cancelled ? "classifier_cancelled" : "classifier_failed",
        cause: first?.error,
        isRetryable:
          !cancelled &&
          failures.every((f) => f.error instanceof LoopZeroAgentError && f.error.isRetryable),
      },
    );
  }
}

/** Options of {@link Classifier.create}. @public */
export interface ClassifierOptions<QS extends ClassifierQuestions> {
  /** Names the classifier in errors, spans and audit records. Non-empty. */
  id: string;
  backend: ClassifierBackend;
  /** One or more questions, by name. Validated at creation. */
  questions: QS;
}

const TRACER_NAME = "loopzero-sdk/classifier";

function startDecideSpan(id: string, backend: ClassifierBackend, count: number): SpanLike {
  const tracer = getTracer(TRACER_NAME);
  if (tracer === undefined) return noopSpan;
  return tracer.startSpan("classifier.decide", {
    attributes: {
      "classifier.id": id,
      "classifier.model": backend.model,
      "classifier.question_count": count,
    },
  });
}

function validateOptions(options: ClassifierOptions<ClassifierQuestions>): void {
  if (typeof options.id !== "string" || options.id.trim().length === 0) {
    throw new DecisionRequestError("classifier id must be a non-empty string");
  }
  const names = Object.keys(options.questions ?? {});
  if (names.length === 0) {
    throw new DecisionRequestError(`classifier "${options.id}" needs at least one question`);
  }
  for (const name of names) {
    const problem = decisionRequestProblem(options.questions[name]);
    if (problem !== undefined) {
      throw new DecisionRequestError(`classifier "${options.id}", question "${name}": ${problem}`);
    }
  }
}

function addUsage(total: ClassifierUsage, usage: ClassifierUsage, shared: boolean): void {
  if (shared) {
    total.inputTokens = Math.max(total.inputTokens, usage.inputTokens);
    total.outputTokens = Math.max(total.outputTokens, usage.outputTokens);
    return;
  }
  total.inputTokens += usage.inputTokens;
  total.outputTokens += usage.outputTokens;
}

function answerOf(outcome: ClassifierBackendOutcome & { ok: true }): ClassifierAnswer {
  return {
    type: "answer",
    value: outcome.value as never,
    reason: outcome.reason,
    model: outcome.model,
    ...(outcome.probabilities !== undefined ? { probabilities: outcome.probabilities } : {}),
  };
}

/**
 * A reusable set of named questions. Create it once, call `decide` per state.
 *
 * ```ts
 * const triage = Classifier.create({
 *   id: "triage",
 *   backend: ClassifierBackend.chat({ model: "openrouter/google/gemini-2.5-flash-lite" }),
 *   questions: {
 *     route: { kind: "choice", question: "Which team handles this?", options: ["billing", "support"] },
 *     urgent: { kind: "boolean", question: "Is the customer blocked right now?" },
 *   },
 * });
 * const { answers } = await triage.decide({ state: ticketText });
 * if (answers.route.type === "answer" && answers.route.value === "billing") routeToBilling();
 * ```
 *
 * @public
 */
export class Classifier<QS extends ClassifierQuestions = ClassifierQuestions> {
  readonly id: string;
  readonly backend: ClassifierBackend;
  readonly questions: QS;

  private constructor(options: ClassifierOptions<QS>) {
    this.id = options.id;
    this.backend = options.backend;
    this.questions = options.questions;
  }

  /** Validate the questions and build the classifier. Throws {@link DecisionRequestError}. */
  static create<const QS extends ClassifierQuestions>(
    options: ClassifierOptions<QS>,
  ): Classifier<QS> {
    validateOptions(options);
    return new Classifier(options);
  }

  /**
   * Ask every question about `state`. Resolves with one answer per question name, or rejects with
   * {@link ClassifierError} when any question got no answer.
   */
  async decide(options: ClassifierDecideOptions): Promise<ClassifierResult<QS>> {
    const started = Date.now();
    const names = Object.keys(this.questions);
    const span = startDecideSpan(this.id, this.backend, names.length);
    try {
      const result = await this.#decide(names, options, started);
      span.setAttribute("classifier.input_tokens", result.usage.inputTokens);
      span.setAttribute("classifier.output_tokens", result.usage.outputTokens);
      span.setAttribute("classifier.status", "answered");
      return result;
    } catch (error) {
      span.setAttribute("classifier.status", "failed");
      if (error instanceof LoopZeroAgentError && error.code !== undefined) {
        span.setAttribute("classifier.error_code", error.code);
      }
      throw error;
    } finally {
      span.end();
    }
  }

  async #decide(
    names: readonly string[],
    options: ClassifierDecideOptions,
    started: number,
  ): Promise<ClassifierResult<QS>> {
    const questions = names.map(
      (name) => ({ ...this.questions[name], context: options.state }) as DecisionQuestion,
    );
    const outcomes = await this.backend.answer(questions, options.signal);
    if (outcomes.length !== questions.length) {
      throw new ClassifierError(
        this.id,
        [
          {
            question: names[0] ?? "",
            error: new Error(
              `backend "${this.backend.model}" returned ${outcomes.length} outcomes for ${questions.length} questions`,
            ),
          },
        ],
        false,
      );
    }
    const usage: ClassifierUsage = { inputTokens: 0, outputTokens: 0 };
    const answers: Record<string, ClassifierAnswer> = {};
    const failures: ClassifierFailure[] = [];
    outcomes.forEach((outcome, index) => {
      const name = names[index] as string;
      if (outcome.ok) {
        addUsage(usage, outcome.usage, this.backend.sharedUsage === true);
        answers[name] = answerOf(outcome);
      } else if (outcome.refused) {
        answers[name] = {
          type: "refusal",
          reason: outcome.error.message,
          model: this.backend.model,
        };
      } else {
        failures.push({ question: name, error: outcome.error });
      }
    });
    if (failures.length > 0) {
      throw new ClassifierError(this.id, failures, options.signal?.aborted === true);
    }
    return {
      classifierId: this.id,
      answers: answers as ClassifierAnswers<QS>,
      usage,
      durationMs: Date.now() - started,
    };
  }
}
