import { openAiCompatibleProfile } from "./openai-compatible.js";

/**
 * Requesty: a hosted router that serves many vendors' models behind one OpenAI-compatible endpoint.
 *
 * Sources, read 2026-12-01:
 * - https://docs.requesty.ai/quickstart.md: base URL `https://router.requesty.ai/v1`, the key in
 *   `REQUESTY_API_KEY` sent as `Authorization: Bearer`, the optional `HTTP-Referer` and `X-Title`
 *   analytics headers, and `gpt-6-luna` as the example model. EU residency is
 *   `https://router.eu.requesty.ai/v1`; reach it with the model's `url`.
 * - https://docs.requesty.ai/features/error-codes.md: `{"error": {"message": ...}}` bodies; 401
 *   for a missing key, 429 for upstream or concurrency limits.
 *
 * A bare id is a managed policy that Requesty routes; `provider/model` pins one host. Either goes
 * after the prefix: `requesty/gpt-6-luna`, `requesty/openai/gpt-6-luna`.
 *
 * @internal
 */
export const REQUESTY = openAiCompatibleProfile({
  name: "requesty",
  displayName: "Requesty",
  baseUrl: "https://router.requesty.ai/v1",
  // Managed policies, the ids a bare `requesty/<id>` routes (models-managed-list.md, read 2026-12-03).
  // `LoopZero.models.list({ provider: "requesty" })` reads it (internal/catalog/requesty-models.ts).
  modelsUrl: "https://router.requesty.ai/v1/models/managed",
  envVars: ["REQUESTY_API_KEY"],
  fallbackModels: ["gpt-6-luna"],
  hostname: "router.requesty.ai",
  signupUrl: "https://app.requesty.ai/api-keys",
  // The header NAMES are Requesty's (quickstart, above). The VALUES are loopzero's own, the same
  // ones the openrouter profile sends: copying another app's would misattribute traffic.
  extraHeaders: { "HTTP-Referer": "https://getloopscale.com", "X-Title": "loopzero" },
});
