---
"loopzero-sdk": minor
---

Add the native decision providers of parity row OC-118: `evaluateNativeDecision` and `evaluateNativeDecisions` answer `DecisionQuestion`s with the decision models of Celeris, Fastino, Levanto, Nace and SubQ over each one's `/systemone` endpoint, batching questions that share a context, with typed `NativeDecisionError` and `NativeUnsupportedQuestionError` failures. They share the System One codec, transport and batching with `evaluateLiquidDecision`, whose behaviour does not change.
