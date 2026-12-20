---
'loopzero-sdk-tools': patch
---

A media generation failure keeps what the provider said about it. `MediaGenerationFailure.detail` carries the scalar fields of the provider's error object, and of the objects one level inside it, as `provider_<field>`, and `provider_message` reads `detail.message` when `detail` is an object. An ElevenLabs refusal of a prompt now reaches the caller with `provider_status`, `provider_reason` and `provider_prompt_suggestion`; before, the detail held 300 characters of raw JSON cut inside a key. (#188)
