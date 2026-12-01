/**
 * The `decision_evaluate` tool: lets an agent hand a bounded judgement (yes or no, one of several
 * options, a score in a range) to a decision model and get back a validated answer with a reason.
 * Every call goes through {@link evaluateDecision}, so the agent gets the same validation and the
 * same typed failures as application code.
 */

import {
  agentFacadeDeps,
  type DecisionAgentDeps,
  DecisionRequestError,
  evaluateDecisionWith,
} from "./decision-evaluation.js";
import {
  decisionRequestProblem,
  retryBudgetProblem,
} from "./internal/decision/decision-contract.js";
import type { CustomTool } from "./types/agent.js";
import type { DecisionQuestion, EvaluateDecisionOptions } from "./types/decision.js";

/** Name the tool is declared under. */
const DECISION_EVALUATE_TOOL_NAME = "decision_evaluate";

/**
 * Options for {@link DecisionEvaluateTool.create}: which model answers, and how it is reached.
 * The run's cancellation signal is passed on each call.
 *
 * @public
 */
export type DecisionEvaluateToolOptions = Omit<EvaluateDecisionOptions, "signal">;

const INPUT_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    kind: {
      type: "string",
      enum: ["boolean", "choice", "score"],
      description:
        "boolean: yes or no. choice: exactly one of options. score: a number in min..max.",
    },
    question: { type: "string", description: "The question to decide." },
    context: {
      type: "string",
      description: "The evidence to judge (quote it; the decision model sees nothing else).",
    },
    instructions: { type: "string", description: "Optional rubric or edge-case guidance." },
    options: {
      type: "array",
      items: { type: "string" },
      description: "For kind=choice: two or more distinct labels.",
    },
    min: { type: "number", description: "For kind=score: lowest allowed score." },
    max: { type: "number", description: "For kind=score: highest allowed score." },
    integer: { type: "boolean", description: "For kind=score: require a whole number." },
  },
  required: ["kind", "question"],
};

const DESCRIPTION =
  "Ask the decision model for a typed judgement: kind=boolean (true/false), kind=choice (one of " +
  "`options`) or kind=score (a number from `min` to `max`). Returns JSON " +
  '{"kind","value","reason","model"}. The answer is validated; a failure is an error, never a ' +
  "guess. Questions are independent: ask a follow-up in a later call.";

/** The tool input as a question; a missing field is caught by the question checks. */
function questionFromInput(input: Record<string, unknown>): DecisionQuestion {
  const { kind, question, context, instructions, options, min, max, integer } = input;
  const candidate = {
    kind,
    question,
    ...(context !== undefined ? { context } : {}),
    ...(instructions !== undefined ? { instructions } : {}),
    ...(kind === "choice" ? { options } : {}),
    ...(kind === "score" ? { min, max, ...(integer !== undefined ? { integer } : {}) } : {}),
  };
  const problem = decisionRequestProblem(candidate);
  if (problem !== undefined) throw new DecisionRequestError(problem);
  return candidate as DecisionQuestion;
}

/**
 * Builds the tool over injected agent factories.
 *
 * @internal
 */
export function createDecisionEvaluateToolWith(
  options: DecisionEvaluateToolOptions,
  deps: () => Promise<DecisionAgentDeps>,
): CustomTool {
  const budget = retryBudgetProblem(options.maxRetries);
  if (budget !== undefined) throw new DecisionRequestError(budget);
  return {
    name: DECISION_EVALUATE_TOOL_NAME,
    description: DESCRIPTION,
    inputSchema: INPUT_SCHEMA,
    handler: async (input, ctx) => {
      const question = questionFromInput(input);
      const signal = ctx?.signal;
      const result = await evaluateDecisionWith(
        question,
        { ...options, ...(signal !== undefined ? { signal } : {}) },
        await deps(),
      );
      return JSON.stringify({
        kind: result.kind,
        value: result.value,
        reason: result.reason,
        model: result.model,
      });
    },
  };
}

/**
 * Factory for the `decision_evaluate` {@link CustomTool}. Use it to give the tool to an agent by
 * hand with a fixed model; `AgentOptions.decisions` attaches it for you and falls back to the
 * agent's own model.
 *
 * @public
 */
export class DecisionEvaluateTool {
  private constructor() {}

  /**
   * Builds `decision_evaluate` answered by `options.model`. An invalid `maxRetries` throws
   * {@link DecisionRequestError} here. A call with an invalid question, an answer that never
   * validates, or a failed run becomes a tool error the agent reads, with the typed error's message.
   */
  static create(options: DecisionEvaluateToolOptions): CustomTool {
    return createDecisionEvaluateToolWith(options, agentFacadeDeps);
  }
}
