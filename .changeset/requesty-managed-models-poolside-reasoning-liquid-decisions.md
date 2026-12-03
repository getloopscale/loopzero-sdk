---
"loopzero-sdk": minor
---

Close the remaining model provider gaps of parity row OC-119.

- `LoopZero.models.list({ provider: "requesty" })` lists Requesty's managed policies from `/v1/models/managed`, with context window, output limit, price per million tokens and capability flags. `ModelListItem` gains the optional `contextWindow`, `maxOutputTokens`, `costPerMillionTokens`, `supportsReasoning`, `supportsVision` and `supportsToolCalling` fields.
- Poolside requests send each assistant turn's reasoning back as `reasoning_content`, as Poolside's docs ask for agentic workflows. Other profiles can opt in with `replayReasoningContent: true`.
- `evaluateLiquidDecision` and `evaluateLiquidDecisions` answer `DecisionQuestion`s with Liquid AI's d1 decision models over `/decisions/v1/systemone`, with typed `LiquidDecisionError` and `LiquidUnsupportedQuestionError` failures.
