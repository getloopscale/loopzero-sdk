/**
 * `AgentOptions.decisions`: validate it at `Agent.create`, and turn it into the
 * `decision_evaluate` tool for each run, answered by the decision model or, when none is set, by
 * the model that run uses.
 *
 * Internal module, not part of the public API.
 */

import { DecisionEvaluateTool } from "../../decision-evaluate-tool.js";
import { ConfigurationError } from "../../errors.js";
import type { AgentOptions, CustomTool, ModelSelection } from "../../types/agent.js";
import { normalizeModel } from "../runtime/model-selection.js";
import { retryBudgetProblem } from "./decision-contract.js";

const TOOL_NAME = "decision_evaluate";

/** Refuse a malformed `decisions` block at `Agent.create`, before any run. */
export function validateDecisionSettings(options: AgentOptions): void {
  const settings: unknown = options.decisions;
  if (settings === undefined) return;
  if (typeof settings !== "object" || settings === null || Array.isArray(settings)) {
    throw new ConfigurationError("decisions must be an object: { model?, maxRetries? }", {
      code: "invalid_decision_settings",
    });
  }
  if (options.cloud !== undefined) {
    throw new ConfigurationError("decisions is local-only: a cloud agent cannot run its tool", {
      code: "invalid_decision_settings",
    });
  }
  const { model, maxRetries } = settings as { model?: unknown; maxRetries?: unknown };
  if (model !== undefined) normalizeModel(model as string | ModelSelection);
  const budget = retryBudgetProblem(maxRetries);
  if (budget !== undefined) {
    throw new ConfigurationError(`decisions.${budget}`, { code: "invalid_decision_settings" });
  }
  if (options.tools?.some((tool) => tool.name === TOOL_NAME) === true) {
    throw new ConfigurationError(
      `decisions adds a tool named "${TOOL_NAME}" and tools already declares one; remove one of them`,
      { code: "invalid_decision_settings" },
    );
  }
}

/** The `decision_evaluate` tool for one run, or none when `decisions` is not set. */
export function decisionToolsForRun(
  agentOptions: AgentOptions,
  effectiveModel: ModelSelection | undefined,
): CustomTool[] {
  const settings = agentOptions.decisions;
  if (settings === undefined) return [];
  const model = settings.model ?? effectiveModel ?? agentOptions.model;
  if (model === undefined) {
    throw new ConfigurationError(
      "decisions is set but neither decisions.model nor the agent's model is, so no model can answer",
      { code: "decision_model_missing" },
    );
  }
  const cwd = agentOptions.local?.cwd;
  const firstCwd = Array.isArray(cwd) ? cwd[0] : cwd;
  return [
    DecisionEvaluateTool.create({
      model,
      ...(agentOptions.apiKey !== undefined ? { apiKey: agentOptions.apiKey } : {}),
      ...(agentOptions.providers !== undefined ? { providers: agentOptions.providers } : {}),
      ...(firstCwd !== undefined ? { cwd: firstCwd } : {}),
      ...(settings.maxRetries !== undefined ? { maxRetries: settings.maxRetries } : {}),
    }),
  ];
}
