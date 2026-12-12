/**
 * Resolve the provider client of a decision's confidence probe with the same precedence a run
 * uses (`resolveRunProvider`: explicit route, then the key's prefix, then the model's prefix, then
 * the environment) and the same credential merge, so the probe reaches the provider and model the
 * decision itself was answered by. Only the primary provider is used: a fallback is a different
 * model, and its probabilities would describe another answerer.
 *
 * Internal module, not part of the public API.
 */

import type { EvaluateDecisionOptions } from "../../types/decision.js";
import { resolveProviderChain } from "../llm/router.js";
import { mergeExplicitApiKey, resolveRunProvider } from "../local-agent/real-local-run-provider.js";
import { normalizeModel } from "../runtime/model-selection.js";
import type { DecisionProbeTarget } from "./decision-confidence.js";

export function resolveDecisionProbeTarget(options: EvaluateDecisionOptions): DecisionProbeTarget {
  const model = normalizeModel(options.model);
  const agentOptions = {
    model: options.model,
    ...(options.apiKey !== undefined ? { apiKey: options.apiKey } : {}),
    ...(options.providers !== undefined ? { providers: options.providers } : {}),
  };
  const { primary, effectiveModelId } = resolveRunProvider({ model, agentOptions });
  const apiKeys = mergeExplicitApiKey(options.providers?.apiKeys, primary, options.apiKey);
  const [client] = resolveProviderChain({
    primary,
    ...(model?.url !== undefined ? { baseUrl: model.url } : {}),
    ...(apiKeys !== undefined ? { apiKeys } : {}),
  });
  if (client === undefined) {
    // `resolveProviderChain` throws a ConfigurationError before returning an empty chain.
    throw new Error(`decision confidence: no provider client for "${primary}"`);
  }
  return { client, model: effectiveModelId };
}
