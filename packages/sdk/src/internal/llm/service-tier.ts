/**
 * `LlmRequest.serviceTier` per provider: what goes on the wire, what is refused, and how the tier a
 * response reports is read back. One table, so every client answers the same request the same way.
 *
 * Sources, read on 2026-12-01:
 * - OpenAI `service_tier` ("default", "flex", "priority"; "fast" is the same tier as "priority"),
 *   echoed on the response: https://developers.openai.com/api/docs/guides/priority-processing
 * - OpenRouter passes `service_tier` through and echoes the tier that served the request:
 *   https://openrouter.ai/docs/guides/features/service-tiers
 * - Gemini OpenAI-compatible endpoint: `service_tier` "flex" or "priority", standard when unset
 *   (https://aistudio.google.com/docs/openai); the tier served is in the `x-gemini-service-tier`
 *   header (https://aistudio.google.com/docs/priority-inference).
 * - Anthropic: `speed: "fast"` runs the same model faster, `usage.speed` reports it
 *   (https://platform.claude.com/docs/en/build-with-claude/fast-mode). Its `service_tier`
 *   parameter only selects a Priority Tier commitment, which is no longer sold
 *   (https://platform.claude.com/docs/en/api/service-tiers), and there is no flex tier.
 *
 * A provider not listed has no documented tier: `"default"` sends nothing there (it is the only
 * tier that provider has) and anything else is refused, never dropped and never served by another
 * model.
 *
 * Internal module, not part of the public API.
 */

import { ConfigurationError } from "../../errors.js";
import type { ServiceTier } from "../../types/agent-prims.js";
import type { LlmRequest } from "./types.js";

/** Chat-completions providers whose documentation defines `service_tier`, and what each accepts. */
const CHAT_COMPLETIONS_TIERS: Readonly<Record<string, readonly ServiceTier[]>> = {
  openai: ["default", "flex", "priority"],
  openrouter: ["default", "flex", "priority"],
  // The `gemini` builtin is an OpenRouter passthrough (`providers/builtin/gemini.ts`).
  gemini: ["default", "flex", "priority"],
  google: ["flex", "priority"],
};

function unsupported(provider: string, tier: ServiceTier): ConfigurationError {
  return new ConfigurationError(
    `provider "${provider}" has no "${tier}" service tier; the request was not sent. Use a ` +
      'provider that offers it (openai, openrouter, google, or anthropic for "priority"), or ' +
      "leave model.serviceTier out",
    { code: "service_tier_unsupported" },
  );
}

/** For a client with no tier at all: let `"default"` through, refuse anything else. */
export function refuseUnsupportedServiceTier(request: LlmRequest, provider: string): void {
  const tier = request.serviceTier;
  if (tier !== undefined && tier !== "default") throw unsupported(provider, tier);
}

/** The chat-completions `service_tier` value for `provider`, or `undefined` to send none. */
export function chatCompletionsServiceTier(
  tier: ServiceTier | undefined,
  provider: string,
): ServiceTier | undefined {
  if (tier === undefined) return undefined;
  if (CHAT_COMPLETIONS_TIERS[provider]?.includes(tier) === true) return tier;
  if (tier === "default") return undefined;
  throw unsupported(provider, tier);
}

/** The Anthropic Messages `speed` value for `provider`, or `undefined` to send none. */
export function anthropicSpeed(
  tier: ServiceTier | undefined,
  provider: string,
): "fast" | undefined {
  if (tier === undefined || tier === "default") return undefined;
  if (tier === "priority" && provider === "anthropic") return "fast";
  throw unsupported(provider, tier);
}

/**
 * A reported tier in the `ServiceTier` vocabulary where it maps onto it: "fast" (OpenRouter's
 * spelling, Anthropic's `usage.speed`) is "priority", "standard" (Anthropic, Gemini) is "default".
 * Any other non-empty word is kept as the provider sent it; anything else is no report.
 */
export function normalizeServedServiceTier(raw: unknown): string | undefined {
  if (typeof raw !== "string" || raw.length === 0) return undefined;
  if (raw === "fast") return "priority";
  if (raw === "standard") return "default";
  return raw;
}
