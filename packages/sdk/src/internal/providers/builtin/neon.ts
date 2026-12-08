import { openAiCompatibleProfile } from "./openai-compatible.js";

/**
 * Neon AI Gateway: the OpenAI-compatible inference gateway of a Neon branch.
 *
 * Sources, read 2026-12-02:
 * - https://neon.com/docs/ai-gateway/get-started.md: the credential is `NEON_AI_GATEWAY_TOKEN`
 *   (`nt_live_...`), sent as `Authorization: Bearer`; the branch host is
 *   `NEON_AI_GATEWAY_BASE_URL` (`https://br-...-api.ai....neon.tech`), and chat completions are
 *   `POST $NEON_AI_GATEWAY_BASE_URL/v1/chat/completions`.
 * - https://neon.com/docs/ai-gateway/models.md: short model ids with no vendor prefix
 *   (`gpt-5-mini`, `gemini-3-flash`), `GET /v1/models` per branch, the Responses API under
 *   `/openai/v1` and Anthropic Messages under `/anthropic`.
 * - OpenClaw `docs/providers/neon.md` (commit 29dd5746, 2026-12-02): a custom
 *   `openai-completions` provider pointed at the branch host plus `/v1`.
 *
 * Every branch has its own host, so there is no default endpoint: `baseUrl` is empty and the
 * router refuses the provider with `provider_base_url_missing` until `NEON_AI_GATEWAY_BASE_URL`
 * or the model's own `url` names one. The variable holds the bare host; the router appends
 * `/v1/chat/completions` to it, or `/chat/completions` when the value already ends in `/v1`.
 *
 * Model ids go after the prefix: `neon/gpt-5-mini`. Models that answer only on the Responses API
 * or the Anthropic endpoint are not reachable through this profile.
 *
 * @internal
 */
export const NEON = openAiCompatibleProfile({
  name: "neon",
  displayName: "Neon AI Gateway",
  baseUrl: "",
  envVars: ["NEON_AI_GATEWAY_TOKEN"],
  signupUrl: "https://console.neon.tech",
});
