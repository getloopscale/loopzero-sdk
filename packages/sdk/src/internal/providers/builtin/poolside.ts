import { openAiCompatibleProfile } from "./openai-compatible.js";

/**
 * Poolside: the Laguna coding models on Poolside-hosted inference, over OpenAI-compatible Chat
 * Completions.
 *
 * Sources, read 2026-12-02:
 * - https://docs.poolside.ai/api/openai-api-examples.md: `POST https://inference.poolside.ai/v1/chat/completions`
 *   and `GET https://inference.poolside.ai/v1/models`, `Authorization: Bearer <api-key>`, model id
 *   `poolside/laguna-s-2.1`; thinking is on by default, streamed as `reasoning_content` before
 *   `content`, and turned off with `chat_template_kwargs.enable_thinking: false`.
 * - https://docs.poolside.ai/tools/openclaw.md: the key lives in `POOLSIDE_API_KEY`; a self-managed
 *   deployment serves the same API at `https://<model-hostname>/v1`.
 * - https://docs.poolside.ai/get-started/supported-models.md: Laguna S 2.1, Laguna XS 2.1, Laguna M.1.
 * - OpenClaw `docs/providers/poolside.md` (commit 29dd5746, 2026-12-02): the provider is a plugin
 *   that Poolside maintains (`@poolside/openclaw-provider`).
 *
 * Poolside's ids carry their own slash, and only the first slash of a model id selects the
 * provider: `poolside/poolside/laguna-s-2.1` sends `poolside/laguna-s-2.1`. Reach a self-managed
 * deployment with the model's `url`.
 *
 * @internal
 */
export const POOLSIDE = openAiCompatibleProfile({
  name: "poolside",
  displayName: "Poolside",
  baseUrl: "https://inference.poolside.ai/v1",
  modelsUrl: "https://inference.poolside.ai/v1/models",
  envVars: ["POOLSIDE_API_KEY"],
  fallbackModels: ["poolside/laguna-s-2.1"],
  hostname: "inference.poolside.ai",
  signupUrl: "https://platform.poolside.ai",
  // https://docs.poolside.ai/api/openai-api-examples.md, "Preserve reasoning in agentic workflows"
  // (read 2026-12-03): keep `reasoning_content` on the assistant turns sent back, or the model can
  // stop reasoning in later steps.
  replayReasoningContent: true,
});
