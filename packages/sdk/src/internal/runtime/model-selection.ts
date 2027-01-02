/**
 * SE8 — boundary normalizer for the model bare-string shorthand.
 *
 * `AgentOptions.model` and `SendOptions.model` accept `string | ModelSelection`
 * (matching every peer SDK's `"provider/model"` shorthand). This is the ONE seam
 * that maps a bare string to `{ id }`, so all downstream code keeps seeing a
 * `ModelSelection`. `"inherit"` is an `AgentOptions`-only sentinel handled inline
 * at the create seam — NOT here — so this helper stays `string | ModelSelection`.
 *
 * Internal module, not part of the public API.
 */

import { ConfigurationError } from "../../errors.js";
import type { ModelSelection, ServiceTier } from "../../types/agent-prims.js";

/** Normalize a model selection: a bare string id → `{ id }`; a valid object/undefined pass through. */
export function normalizeModel(m: string | ModelSelection | undefined): ModelSelection | undefined {
  if (m === undefined) return m;
  if (typeof m !== "string") {
    refuseEmptyThinkingParam(m);
    refuseUnknownServiceTier(m);
    refuseUrlCredentials(m);
    return m;
  }
  const id = m.trim();
  if (id.length === 0) {
    throw new ConfigurationError(
      'model must be a non-empty "provider/model" id string or a ModelSelection object',
      { code: "invalid_model_selection" },
    );
  }
  return { id };
}

const SERVICE_TIERS: ReadonlySet<unknown> = new Set<ServiceTier>(["default", "flex", "priority"]);

/**
 * A tier the SDK does not know would reach a provider as whatever string the caller typed, so it is
 * refused here, before any request. Checked at runtime because a JavaScript caller is not held to
 * the {@link ServiceTier} type.
 */
function refuseUnknownServiceTier(selection: ModelSelection): void {
  const tier: unknown = selection.serviceTier;
  if (tier === undefined || SERVICE_TIERS.has(tier)) return;
  throw new ConfigurationError(
    `model.serviceTier "${String(tier)}" is not a service tier; use "default", "flex" or ` +
      '"priority", or leave it out to send no tier',
    { code: "invalid_service_tier" },
  );
}

/**
 * A `thinking` param with no effort reaches the provider as no reasoning at all, with nothing
 * naming the param, so it is refused here, before any request. Omitting the param is how a caller
 * asks for no reasoning. The value is checked at runtime even though it is typed `string`, because
 * a JavaScript caller can leave it out.
 */
function refuseEmptyThinkingParam(selection: ModelSelection): void {
  for (const param of selection.params ?? []) {
    const value: unknown = param.value;
    if (param.id === "thinking" && (typeof value !== "string" || value.trim().length === 0)) {
      throw new ConfigurationError(
        'model.params "thinking" needs a non-empty reasoning effort (for example "low" or "high"); ' +
          "leave the param out to request no reasoning",
        { code: "invalid_model_param" },
      );
    }
  }
}

/**
 * Node's `fetch` rejects URLs containing userinfo (username or password before `@`) before any
 * request leaves the process, and the registry strips userinfo on persist (#236). Refusing
 * credentials at the selection boundary lets `Agent.create`, `Agent.resume` and `send` fail fast
 * with a typed error without repeating the secret (#237).
 */
function refuseUrlCredentials(selection: ModelSelection): void {
  const url: unknown = selection.url;
  if (typeof url !== "string" || !URL.canParse(url)) return;
  const parsed = new URL(url);
  if (parsed.username === "" && parsed.password === "") return;
  throw new ConfigurationError(
    "model.url must not include credentials (userinfo); pass credentials via `apiKey` or " +
      "`providers.apiKeys` instead",
    { code: "invalid_model_url" },
  );
}
