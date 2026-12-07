---
"loopzero-sdk": minor
---

`FakeModelRequest` gains `body`, the whole parsed request body the `startFakeModelServer` and `startScriptedModelServer` test servers received, and `{}` for a body that was not JSON. The recorded request used to keep only `model`, `stream`, `messages` and `tools`, so a test could not see `service_tier` or `stream_options` and read their absence as the SDK dropping them. An `openrouter` selection with its own `url` and `serviceTier: "priority"` does send `service_tier: "priority"`; a test now asserts it through `server.requests[0].body`.
