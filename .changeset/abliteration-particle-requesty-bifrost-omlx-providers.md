---
"loopzero-sdk": minor
---

Add five OpenAI-compatible model providers as builtins.

- `abliteration/` (`https://api.abliteration.ai/v1`, `ABLITERATION_API_KEY` or `ABLIT_KEY`), `particle/` (`https://api.particle.ai/v1`, `PARTICLE_API_KEY`) and `requesty/` (`https://router.requesty.ai/v1`, `REQUESTY_API_KEY`, sent with the `HTTP-Referer` and `X-Title` analytics headers).
- `bifrost/` for a self-hosted Bifrost gateway (`http://localhost:8080/openai`, optional `BIFROST_VIRTUAL_KEY`, `BIFROST_BASE_URL` to move it) and `omlx/` for a local oMLX server (`http://localhost:8000`, optional `OMLX_API_KEY`, `OMLX_HOST` to move it). Both need no key, like LM Studio.
- `providerFromApiKeyPrefix` attributes `sk-bf-` keys to `bifrost` instead of `openai`.
- Secret redaction masks Particle `pai-` keys.
