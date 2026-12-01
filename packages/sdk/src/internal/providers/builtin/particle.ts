import { openAiCompatibleProfile } from "./openai-compatible.js";

/**
 * Particle: Particle-1 and the other Particle-hosted models over OpenAI-compatible Chat Completions.
 *
 * Sources, read 2026-12-01:
 * - https://docs.particle.ai/quickstart.md: base URL `https://api.particle.ai/v1`,
 *   `Authorization: Bearer $PARTICLE_API_KEY`, `GET /v1/models` lists `particle-ai/particle-1`.
 * - https://docs.particle.ai/authentication.md: keys start with `pai-`; 401
 *   `invalid_bearer_credential`, 402 `insufficient_credits`, 403 `insufficient_scope`, all in the
 *   OpenAI error envelope.
 * - https://docs.particle.ai/errors.md: 429 `fleet_capacity_exhausted` with `Retry-After: 1`.
 * - https://docs.particle.ai/regional-endpoints.md: `https://us.api.particle.ai/v1` keeps inference
 *   on US GPUs with the same key and model ids. Reach it with the model's `url`.
 *
 * Particle's ids carry their own slash, and only the first slash of a model id selects the
 * provider: `particle/particle-ai/particle-1` sends `particle-ai/particle-1`.
 *
 * @internal
 */
export const PARTICLE = openAiCompatibleProfile({
  name: "particle",
  displayName: "Particle",
  baseUrl: "https://api.particle.ai/v1",
  modelsUrl: "https://api.particle.ai/v1/models",
  envVars: ["PARTICLE_API_KEY"],
  fallbackModels: ["particle-ai/particle-1"],
  hostname: "api.particle.ai",
  signupUrl: "https://platform.particle.ai",
});
