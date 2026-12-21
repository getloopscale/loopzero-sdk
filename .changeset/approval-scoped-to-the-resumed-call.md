---
"loopzero-sdk": patch
---

An `allow` decision given on resume now approves only the call it names. Before, it also approved any later call in the same run that reused that `tool_use` id, so a gated tool ran without asking when a provider repeated ids, as Ollama's native client and the Responses fallback id do. ([#198](https://github.com/getloopscale/loopzero-sdk/issues/198))
