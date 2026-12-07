---
"loopzero-sdk": minor
---

`estimateLiquidNumber(question, options)` asks Liquid's decision models for a number from `min` to `max`, such as a duration or a rating on a continuous scale. It returns the median as `value` and the 10th and 90th percentiles as `interval`, with `reason`, `model` and `usage`. The question takes the same `question`, `context` and `instructions` as a decision question, and the options are those of `evaluateLiquidDecision`. Only `d1.2` and later answer it; the deprecated models answer `422`. New types: `LiquidNumberQuestion` and `LiquidNumberEstimate`.
