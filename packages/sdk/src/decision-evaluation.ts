/**
 * `evaluateDecision`: ask a model one question whose answer has a declared kind (boolean, one
 * choice among options, or a score in a range) and get back a validated value with a reason, so
 * code can branch on a model's judgement.
 *
 * Built on the same forced-tool technique as `Agent.generateObject`: a short-lived agent whose
 * only tool is `answer`, with the answer's JSON schema derived from the question. The answer is
 * then checked by hand against the question, because a schema the provider may ignore is not a
 * guarantee. A rejected answer is retried with the reason it was rejected, up to `maxRetries`
 * times, and then fails with {@link DecisionAnswerError}. Nothing falls back to a default value.
 */

import { LoopZeroAgentError } from "./errors-base.js";
import {
  checkDecisionAnswer,
  DECISION_SYSTEM_PROMPT,
  DEFAULT_DECISION_RETRIES,
  decisionAnswerSchema,
  decisionCorrectionPrompt,
  decisionPrompt,
  decisionRequestProblem,
  retryBudgetProblem,
} from "./internal/decision/decision-contract.js";
import { normalizeModel } from "./internal/runtime/model-selection.js";
import { disposeAndDeleteTransient, extractUsage } from "./internal/structured-output-helpers.js";
import type { AgentOptions, CustomTool, SDKAgent } from "./types/agent.js";
import type {
  DecisionKind,
  DecisionQuestion,
  DecisionResult,
  DecisionUsage,
  DecisionValue,
  DecisionViolation,
  EvaluateDecisionOptions,
} from "./types/decision.js";

/**
 * The question or the options are invalid (fewer than two choices, `min >= max`, a bad retry
 * budget, an empty model id). Thrown before any model call. Code `decision_invalid_request`.
 *
 * @public
 */
export class DecisionRequestError extends LoopZeroAgentError {
  override readonly name: string = "DecisionRequestError";
  constructor(readonly detail: string) {
    super(`decision request is invalid: ${detail}`, {
      code: "decision_invalid_request",
      isRetryable: false,
    });
  }
}

/**
 * Every attempt gave an answer that does not fit the question: no answer, a malformed one, a
 * choice outside the options, or a score outside the range. `violations` lists each attempt.
 * Code `decision_invalid_answer`.
 *
 * @public
 */
export class DecisionAnswerError extends LoopZeroAgentError {
  override readonly name: string = "DecisionAnswerError";
  constructor(
    readonly kind: DecisionKind,
    readonly model: string,
    readonly violations: readonly DecisionViolation[],
  ) {
    const last = violations[violations.length - 1];
    super(
      `decision (${kind}) by model "${model}" got no valid answer in ${violations.length} ` +
        `attempt(s); last: ${last?.kind ?? "none"}: ${last?.detail ?? ""}`,
      { code: "decision_invalid_answer", isRetryable: false },
    );
  }
}

/**
 * The model run itself failed (credential, provider, network) or was cancelled, so no answer could
 * be judged. `cause` is the run's own error. Code `decision_run_failed` or `decision_cancelled`.
 *
 * @public
 */
export class DecisionRunError extends LoopZeroAgentError {
  override readonly name: string = "DecisionRunError";
  constructor(
    readonly model: string,
    readonly status: string,
    cause?: unknown,
  ) {
    const cancelled = status === "cancelled";
    const why = cause instanceof Error ? `: ${cause.message}` : "";
    super(`decision run on model "${model}" ended ${status}${why}`, {
      code: cancelled ? "decision_cancelled" : "decision_run_failed",
      cause,
      // Retryable only when the run's own typed error says so (a rate limit, a timeout).
      isRetryable: !cancelled && cause instanceof LoopZeroAgentError && cause.isRetryable,
    });
  }
}

/** How the evaluator reaches `Agent.create` / `Agent.delete` (injected so tests can script it). */
export interface DecisionAgentDeps {
  create: (options: AgentOptions) => Promise<SDKAgent>;
  delete: (agentId: string) => Promise<void>;
}

function assertAskable(question: DecisionQuestion, options: EvaluateDecisionOptions): string {
  const problem = decisionRequestProblem(question) ?? retryBudgetProblem(options.maxRetries);
  if (problem !== undefined) throw new DecisionRequestError(problem);
  let modelId: string | undefined;
  try {
    modelId = normalizeModel(options.model)?.id;
  } catch (cause) {
    throw new DecisionRequestError(cause instanceof Error ? cause.message : String(cause));
  }
  if (modelId === undefined || modelId.trim().length === 0) {
    throw new DecisionRequestError("model is required");
  }
  return modelId;
}

function answerAgentOptions(
  options: EvaluateDecisionOptions,
  answerTool: CustomTool,
): AgentOptions {
  return {
    model: options.model,
    local: { cwd: options.cwd ?? process.cwd() },
    systemPrompt: DECISION_SYSTEM_PROMPT,
    tools: [answerTool],
    // The answering agent judges; it reads nothing and runs nothing, and leaves no transcript.
    withheldBuiltinTools: ["shell", "memory_search", "memory_get"],
    memory: { enabled: false },
    ...(options.apiKey !== undefined ? { apiKey: options.apiKey } : {}),
    ...(options.providers !== undefined ? { providers: options.providers } : {}),
  };
}

/** Read the flag through a call: TypeScript would keep a narrowing from before an `await`. */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/** One model attempt: what the `answer` tool captured, if anything, and the run's outcome. */
async function attemptOnce(
  agent: SDKAgent,
  message: string,
  signal: AbortSignal | undefined,
  capture: { raw: unknown; called: boolean },
): Promise<{ status: string; error: unknown; usage: DecisionUsage }> {
  capture.raw = undefined;
  capture.called = false;
  const run = await agent.send(message, signal !== undefined ? { signal } : {});
  const result = await run.wait();
  const error = (result as { error?: { cause?: unknown } }).error;
  return { status: result.status, error: error?.cause ?? error, usage: extractUsage(result) };
}

/**
 * Implementation of {@link evaluateDecision} over injected agent factories.
 *
 * @internal
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one bounded retry loop whose branches (cancelled, run failed, no answer, rejected, accepted) read best together; the checks themselves live in decision-contract.ts.
export async function evaluateDecisionWith<const Q extends DecisionQuestion>(
  question: Q,
  options: EvaluateDecisionOptions,
  deps: DecisionAgentDeps,
): Promise<DecisionResult<Q>> {
  const modelId = assertAskable(question, options);
  if (isAborted(options.signal)) throw new DecisionRunError(modelId, "cancelled");
  const maxRetries = options.maxRetries ?? DEFAULT_DECISION_RETRIES;
  const capture = { raw: undefined as unknown, called: false };
  const answerTool: CustomTool = {
    name: "answer",
    description: "Record your answer to the decision question. Call it exactly once.",
    inputSchema: decisionAnswerSchema(question),
    handler: (input) => {
      if (!capture.called) {
        capture.called = true;
        capture.raw = input;
      }
      return "Answer recorded. Reply with the single word: done.";
    },
  };
  const agent = await deps.create(answerAgentOptions(options, answerTool));
  const usage: DecisionUsage = { inputTokens: 0, outputTokens: 0 };
  const violations: DecisionViolation[] = [];
  try {
    let message = decisionPrompt(question);
    for (let attempt = 1; attempt <= maxRetries + 1; attempt += 1) {
      const outcome = await attemptOnce(agent, message, options.signal, capture);
      usage.inputTokens += outcome.usage.inputTokens;
      usage.outputTokens += outcome.usage.outputTokens;
      if (outcome.status === "cancelled" || isAborted(options.signal)) {
        throw new DecisionRunError(modelId, "cancelled", outcome.error);
      }
      if (!capture.called && outcome.status !== "finished") {
        throw new DecisionRunError(modelId, outcome.status, outcome.error);
      }
      const checked = capture.called
        ? checkDecisionAnswer(question, capture.raw)
        : ({ ok: false, kind: "no_answer", detail: "you did not call the answer tool" } as const);
      if (checked.ok) {
        return {
          kind: question.kind,
          value: checked.value as DecisionValue<Q>,
          reason: checked.reason,
          model: modelId,
          attempts: attempt,
          usage,
        };
      }
      violations.push({ attempt, kind: checked.kind, detail: checked.detail, raw: capture.raw });
      message = decisionCorrectionPrompt(question, checked.detail);
    }
    throw new DecisionAnswerError(question.kind, modelId, violations);
  } finally {
    await disposeAndDeleteTransient(agent, deps.delete);
  }
}

/**
 * Ask `options.model` one decision question and return its validated, typed answer.
 *
 * ```ts
 * const route = await evaluateDecision(
 *   { kind: "choice", question: "Which team owns this ticket?", context: ticket,
 *     options: { billing: "Invoices and refunds", support: "Outages and bugs" } },
 *   { model: "openrouter/google/gemini-2.5-flash-lite" },
 * );
 * if (route.value === "billing") { ... } // route.value: "billing" | "support"
 * ```
 *
 * Rejects with {@link DecisionRequestError} before any model call when the question is invalid,
 * {@link DecisionAnswerError} when no attempt produced a valid answer, and
 * {@link DecisionRunError} when the run failed or `signal` cancelled it.
 *
 * @public
 */
export async function evaluateDecision<const Q extends DecisionQuestion>(
  question: Q,
  options: EvaluateDecisionOptions,
): Promise<DecisionResult<Q>> {
  return evaluateDecisionWith(question, options, await agentFacadeDeps());
}

/**
 * `Agent.create` / `Agent.delete` through the facade seam, resolved on use so this module does not
 * import `agent.ts`.
 *
 * @internal
 */
export async function agentFacadeDeps(): Promise<DecisionAgentDeps> {
  const { getAgentFacade } = await import("./internal/runtime/registry/agent-factory-registry.js");
  const facade = getAgentFacade();
  return {
    create: (agentOptions) => facade.create(agentOptions),
    delete: (agentId) => facade.delete(agentId),
  };
}
