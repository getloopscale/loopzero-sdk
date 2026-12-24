---
"loopzero-sdk": patch
---

Approving a tool call no longer fails the turn when an older call of the conversation was abandoned by a newer message. The resume sent that older call without a result, and the provider refused the request.
