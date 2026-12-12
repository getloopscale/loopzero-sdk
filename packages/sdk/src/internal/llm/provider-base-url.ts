/**
 * Where a chat-completions provider is reached: the base-URL variable a provider documents, and the
 * refusal of a provider whose endpoint resolved to nothing.
 *
 * Internal module, not part of the public API.
 */

import { ConfigurationError } from "../../errors.js";
import type { ProviderProfile } from "../providers/index.js";

/**
 * Base-URL override read from the environment, for the providers that document one.
 *
 * `ollama` is deliberately absent. It never reached this switch: `selectTransport` returns
 * `OllamaNativeClient` for it before the `chat_completions` body runs, so `OLLAMA_HOST` is read at
 * that earlier branch instead. The arm that used to sit here was unreachable and read like the
 * mechanism implementing `OLLAMA_HOST` — a decoy that cost a measurement pass (B-097).
 *
 * Exported for `models.list`, whose keyless listing must ask the server turns are sent to.
 */
export function resolveBaseUrlEnvOverride(providerName: string): string | undefined {
  switch (providerName) {
    case "openai":
      return process.env.OPENAI_API_BASE_URL;
    case "openrouter":
      return process.env.OPENROUTER_API_BASE_URL;
    case "lmstudio":
      return process.env.LMSTUDIO_HOST;
    case "llamacpp":
      return process.env.LLAMACPP_HOST;
    case "omlx":
      return process.env.OMLX_HOST;
    case "bifrost":
      return process.env.BIFROST_BASE_URL;
    case "llama-app":
      return process.env.LLAMA_APP_HOST;
    case "neon":
      return process.env.NEON_AI_GATEWAY_BASE_URL;
    case "poolside":
      return process.env.POOLSIDE_BASE_URL;
    default:
      return undefined;
  }
}

/** The variable that names the endpoint of a provider whose profile has none (`baseUrl: ""`). */
const BASE_URL_VARIABLE_BY_PROVIDER: Readonly<Record<string, string>> = {
  neon: "NEON_AI_GATEWAY_BASE_URL",
};

/**
 * Refuses a chat-completions endpoint that resolved to nothing: a profile with no default URL (a
 * Neon branch host is per branch), no base-URL variable and no `ModelSelection.url`. Without this
 * the transport would POST to a relative `/v1/chat/completions` and fail with a URL parse error
 * that names neither the provider nor the variable that fixes it.
 */
export function assertBaseUrlResolved(
  profile: ProviderProfile,
  resolved: string | undefined,
): void {
  if (resolved !== undefined && resolved.trim().length > 0) return;
  const variable = BASE_URL_VARIABLE_BY_PROVIDER[profile.name];
  const viaVariable = variable !== undefined ? `Set ${variable}, or pass` : "Pass";
  throw new ConfigurationError(
    `Provider "${profile.name}" has no default endpoint. ${viaVariable} the endpoint as the ` +
      `model's \`url\` (ModelSelection.url).`,
    { code: "provider_base_url_missing" },
  );
}
