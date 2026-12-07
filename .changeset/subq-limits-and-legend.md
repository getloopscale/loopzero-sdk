---
"loopzero-sdk": patch
---

`evaluateNativeDecision` and `evaluateNativeDecisions` follow SubQ's current Decisions API docs. A choice takes at most 2,500 options, where the SDK allowed 10,000. The retired ids `subq-snap-1.1` and `subq-snap-preview` keep SubQ's earlier limits: 128 questions a request, 255 options and 4 images. A SubQ score answer must echo the levels sent as its `legend`, and one that does not rejects with `NativeDecisionError` (`invalid_response`).
