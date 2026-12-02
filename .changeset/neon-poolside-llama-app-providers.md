---
"loopzero-sdk": minor
"loopzero-sdk-memory": minor
---

Add three model providers as builtins, local oMLX embeddings, and a Vertex quota project.

- `neon/` for the Neon AI Gateway of a branch: `NEON_AI_GATEWAY_TOKEN` as the bearer and `NEON_AI_GATEWAY_BASE_URL` as the branch host. A branch has no shared endpoint, so with neither that variable nor the model's `url` set the router refuses the provider with `ConfigurationError` code `provider_base_url_missing`, which names the variable. `providerFromApiKeyPrefix` attributes `nt_live_` tokens to `neon`.
- `poolside/` for Poolside-hosted Laguna models (`https://inference.poolside.ai/v1`, `POOLSIDE_API_KEY`). Model ids keep their own prefix: `poolside/poolside/laguna-s-2.1`.
- `llama-app/` for llama.cpp's desktop app (`http://127.0.0.1:9931`, optional `LLAMA_APP_API_KEY`, `LLAMA_APP_HOST` to move it). It needs no key, like LM Studio, and its models compress with themselves.
- The `omlx` memory embedding adapter sends `POST /v1/embeddings` to a local oMLX server, with `bge-m3` as the default model, and reuses `OMLX_HOST` and `OMLX_API_KEY`.
- Vertex requests carry `x-goog-user-project` when `GOOGLE_CLOUD_QUOTA_PROJECT` is set, for Gemini and for Claude.

Fixed: a Chat Completions stream whose `delta.content` arrived as an array of typed blocks lost that chunk's text. Neon AI Gateway documents this shape for some Claude and Gemini models. The text of each `text` block now reaches the answer.
