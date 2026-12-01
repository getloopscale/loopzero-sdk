---
"loopzero-sdk": minor
---

Add decision batches and decision confidence.

- `evaluateDecisions(questions, { concurrency })` evaluates many decision questions with at most `concurrency` (1 to 32, default 4) running at once, and returns one outcome per question in input order: `{ index, ok: true, result }` or `{ index, ok: false, error }` with the typed error `evaluateDecision` would have thrown.
- `confidence: true` (or `{ topLogprobs }`) on `evaluateDecision` and `evaluateDecisions` sends one extra one-token request asking for log probabilities and returns `result.confidence` with the probability of each answer. When the provider returns no log probabilities, `confidence` says `available: false` and carries no number. Score questions get no confidence.
