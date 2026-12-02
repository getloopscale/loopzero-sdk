---
"loopzero-sdk": minor
---

`ModelSelection.serviceTier` (`"default"`, `"flex"` or `"priority"`) asks the provider for a processing tier on the same model, for every run of an agent or, through `SendOptions.model`, from one send on. OpenAI, OpenRouter and the `gemini` OpenRouter route receive it as `service_tier`; the `google` Gemini endpoint receives `"flex"` and `"priority"` as `service_tier` and nothing for `"default"`; Anthropic receives `"priority"` as `speed: "fast"`. Any other provider, and `"flex"` on Anthropic, fails the run with a `ConfigurationError` (code `service_tier_unsupported`) naming the provider before the request is sent. `"default"` sends nothing to a provider that has no tiers. An unknown value is refused at `Agent.create` and at the send with code `invalid_service_tier`. `RunResult.servedServiceTier` reports the tier the provider says it served, which can be `"default"` when a `"priority"` request was downgraded. New exported type `ServiceTier`.
