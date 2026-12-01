import { openAiCompatibleProfile } from "./openai-compatible.js";

/**
 * Abliteration: abliterated open-weight models behind an OpenAI-compatible Chat Completions API.
 *
 * Sources, read 2026-12-01:
 * - https://docs.abliteration.ai/api/introduction.md: base URL `https://api.abliteration.ai/v1`,
 *   `POST /v1/chat/completions`, `Authorization: Bearer $ABLIT_KEY`.
 * - https://docs.abliteration.ai/api/errors.md: OpenAI-shaped error body; 401 bad key, 402 no
 *   credits, 403 policy, 429 rate limited with `Retry-After`.
 * - https://docs.abliteration.ai/models.md: the model ids, `abliterated-model-large-flash` first.
 * - OpenClaw `extensions/abliteration/openclaw.plugin.json` (commit 6410ff2f, 2026-12-01) names
 *   `ABLITERATION_API_KEY` as the primary variable and the vendor's `ABLIT_KEY` as the second.
 *
 * Model ids go after the prefix: `abliteration/abliterated-model-large-flash`.
 *
 * @internal
 */
export const ABLITERATION = openAiCompatibleProfile({
  name: "abliteration",
  displayName: "Abliteration",
  baseUrl: "https://api.abliteration.ai/v1",
  modelsUrl: "https://api.abliteration.ai/v1/models",
  envVars: ["ABLITERATION_API_KEY", "ABLIT_KEY"],
  fallbackModels: ["abliterated-model-large-flash"],
  hostname: "api.abliteration.ai",
  signupUrl: "https://abliteration.ai/console",
});
