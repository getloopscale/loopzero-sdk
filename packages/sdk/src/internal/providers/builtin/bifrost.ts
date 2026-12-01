import type { ProviderProfile } from "../types.js";

/**
 * Bifrost: a self-hosted model gateway. This profile talks to its OpenAI-compatible integration.
 *
 * Sources, read 2026-12-01:
 * - https://docs.getbifrost.ai/integrations/openai-sdk/overview.md: OpenAI SDK `base_url`
 *   `http://localhost:8080/openai`, model ids qualified by upstream provider
 *   (`anthropic/claude-3-sonnet-20240229`, `ollama/llama3.1:8b`), `gpt-4o-mini` as the default.
 * - https://docs.getbifrost.ai/api-reference/openai-integration/create-chat-completion-openai-format.md:
 *   `POST /openai/v1/chat/completions` (also served without `/v1`); a virtual key (`sk-bf-...`) may
 *   be sent as `Authorization: Bearer`, as `x-api-key`, or as `x-bf-vk`.
 * - OpenClaw `docs/providers/bifrost.md` and `extensions/bifrost/openclaw.plugin.json` (commit
 *   6410ff2f, 2026-12-01): `BIFROST_VIRTUAL_KEY` holds the key, and a gateway may allow anonymous
 *   inference.
 *
 * The key is optional, so `authType` is `"none"`, as for LM Studio: with `BIFROST_VIRTUAL_KEY` set
 * it is sent as the bearer, and without it the router sends the placeholder bearer `bifrost`.
 * `BIFROST_BASE_URL` points the profile at another gateway; give the gateway's OpenAI base
 * (`http://gw:8080/openai` or `http://gw:8080/openai/v1`). A model's own `url` outranks it.
 *
 * Keep Bifrost's qualified ids after the prefix: `bifrost/ollama/llama3.1:8b` sends
 * `ollama/llama3.1:8b`.
 *
 * @internal
 */
export const BIFROST: ProviderProfile = {
  name: "bifrost",
  displayName: "Bifrost",
  apiMode: "chat_completions",
  envVars: ["BIFROST_VIRTUAL_KEY"],
  authType: "none",
  baseUrl: "http://localhost:8080/openai",
  modelsUrl: "http://localhost:8080/openai/v1/models",
  hostname: "localhost",
  fallbackModels: ["gpt-4o-mini"],
};
