---
"loopzero-sdk": minor
---

Add typed model decisions.

- `evaluateDecision(question, options)` asks a model a boolean, choice or score question and returns `{ kind, value, reason, model, attempts, usage }`, with `value` typed from the question. The answer is checked against the question; a rejected answer is retried with the reason up to `maxRetries` times (default 2), then fails with `DecisionAnswerError`. `DecisionRequestError` and `DecisionRunError` cover an invalid question and a failed or cancelled run.
- `decisions: { model?, maxRetries? }` on `Agent.create` gives the agent a `decision_evaluate` tool answered by the decision model, or by the run's own model when `model` is unset. `DecisionEvaluateTool.create({ model })` builds the same tool by hand.
