---
"loopzero-sdk": patch
---

Refuse credentials (userinfo) in `ModelSelection.url` at `Agent.create`, `Agent.resume` and `send` with a `ConfigurationError` (`invalid_model_url`) instead of letting `fetch` fail on every turn with `transport_failure`, and redact URL userinfo and known secrets from transport error messages (#237).
