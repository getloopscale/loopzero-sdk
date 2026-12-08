import type { ProviderProfile } from "../types.js";

/**
 * Llama: llama.cpp's desktop app for macOS and Windows, which serves the GGUF models downloaded in
 * it through llama-server's OpenAI-compatible API.
 *
 * Sources, read 2026-12-02:
 * - OpenClaw `docs/providers/llama.md` (commit 29dd5746, 2026-12-02): the app listens on
 *   `http://127.0.0.1:9931/v1`, loads a model on its first request, lists its models live, and
 *   needs no API key.
 * - OpenClaw `extensions/llama-cpp/src/external-server/defaults.ts` (same commit): provider id
 *   `llama-app`, origin `http://127.0.0.1:9931`, optional key variable `LLAMA_APP_API_KEY`.
 *
 * Like LM Studio, `authType` is `"none"`: `LLAMA_APP_API_KEY` is sent when set and the placeholder
 * bearer `llama-app` otherwise. `LLAMA_APP_HOST` points it at another port or machine; the base URL
 * is host-only so the router appends `/v1/chat/completions` and `models.list` asks `/v1/models`.
 *
 * There is no default model: the id is the one the app shows (`llama-app/ggml-org/gemma-4-E4B-it-GGUF:Q8_0`).
 *
 * @internal
 */
export const LLAMA_APP: ProviderProfile = {
  name: "llama-app",
  displayName: "Llama",
  apiMode: "chat_completions",
  envVars: ["LLAMA_APP_API_KEY"],
  authType: "none",
  baseUrl: "http://127.0.0.1:9931",
  modelsUrl: "http://127.0.0.1:9931/v1/models",
  hostname: "127.0.0.1",
  fallbackModels: [],
};
