---
"loopzero-sdk": minor
---

Breaking: the decision API moved from `loopzero-sdk` to the new `loopzero-sdk/decision` sub-path. Change the import and nothing else: the 86 names keep their signatures.

```ts
// before
import { evaluateDecision, evaluateNativeDecision } from "loopzero-sdk";
// after
import { evaluateDecision, evaluateNativeDecision } from "loopzero-sdk/decision";
```

Moved: `decide`, `DecisionEvaluateTool`, `evaluateDecision`, `evaluateDecisions`, `evaluateLiquidDecision`, `evaluateLiquidDecisions`, `estimateLiquidNumber`, `evaluateNativeDecision`, `evaluateNativeDecisions`, `evaluateRerankDecision`, `sortLevantoItems` and `tagLevantoContent`; their error classes (`DecisionAnswerError`, `DecisionRequestError`, `DecisionRunError`, `DecisionChecksumError`, `LiquidDecisionError`, `LiquidUnsupportedQuestionError`, `NativeDecisionError`, `NativeUnsupportedQuestionError`, `RerankBackendError`, `RerankUnsupportedQuestionError`); and their types (`DecisionQuestion`, `DecisionResult` and the rest of `types/decision`, plus the `Levanto*`, `Liquid*`, `Native*` and `Rerank*` option, result and failure types). `AgentOptions.decisions` and its `DecisionModelSettings` type stay on the root.

The root entry was 51510 bytes gzipped against its 34500 byte budget, and these backends were most of the difference. It is now 32604 bytes. Measured on the built files, the code that `import "loopzero-sdk"` loads before any call shrank by 18266 gzipped bytes, so the cut is real and not a move into a shared chunk. The package is `0.Y`, so the API stability policy ships this break as a minor.
