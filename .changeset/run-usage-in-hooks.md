---
"loopzero-sdk": minor
---

The `post_assistant_reply` and `on_session_end` hooks carry the run's `usage` and `cost`, the same values `RunResult.usage` and `RunResult.cost` report. An app could record the cost of the runs it started itself, but a run the framework starts for it (an agent served on a route) reached app code only through hooks, and none of them carried usage. Both fields are optional: `usage` is absent when the provider reported none, and `cost` also when the model has no price in the pricing registry. `on_session_start` shares `SessionLifecycleContext` and never sets them.
