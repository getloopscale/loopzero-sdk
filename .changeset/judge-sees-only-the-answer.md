---
"loopzero-sdk": patch
---

The judge of `runUntil` and `runGoalLoop` no longer sends an answer back over a fact it cannot check. It sees only the answer, so it now looks at whether every part the goal asks for is there. An answer with a part missing, or only promised, still goes back.
