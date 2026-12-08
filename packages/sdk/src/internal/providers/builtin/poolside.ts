import { openAiCompatibleProfile } from "./openai-compatible.js";

/**
 * Poolside: the Laguna coding models over OpenAI-compatible Chat Completions, on Poolside-hosted
 * inference by default or on a self-managed deployment.
 *
 * The hosted inference takes no new accounts. On 2026-12-07, getloopscale/loopzero-sdk#11 recorded
 * that platform.poolside.ai announces the shutdown of its inference and that its sign-up refuses
 * accounts outside Poolside's own organisation; `inference.poolside.ai` still answers keys issued
 * before. The default stays, so those keys keep working. Everyone else runs Laguna on a
 * self-managed deployment and sets `POOLSIDE_BASE_URL` to it (or the model's `url`); `signupUrl`
 * points at the page that lists the access methods.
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
 * - https://docs.poolside.ai/api/overview.md (read 2026-12-07): three access methods, the hosted
 *   `https://inference.poolside.ai/v1`, self-managed `https://<model-hostname>/v1`, and OpenRouter.
 *
 * Poolside's ids carry their own slash, and only the first slash of a model id selects the
 * provider: `poolside/poolside/laguna-s-2.1` sends `poolside/laguna-s-2.1`.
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
  signupUrl: "https://docs.poolside.ai/api/overview.md",
  // https://docs.poolside.ai/api/openai-api-examples.md, "Preserve reasoning in agentic workflows"
  // (read 2026-12-03): keep `reasoning_content` on the assistant turns sent back, or the model can
  // stop reasoning in later steps.
  replayReasoningContent: true,
});
