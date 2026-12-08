---
"loopzero-sdk": patch
---

`post_assistant_reply` fires once per run (#12). It fired on every `wait()` of the run, and the SDK awaits a run besides the caller, so each turn ran the hook at least twice. Since 0.4.0 the hook carries the run's `usage` and `cost`, so an app that records usage there counted every run twice.
