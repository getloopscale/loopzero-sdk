---
"loopzero-sdk": patch
---

A session transcript dates a model reply, and the tool results inside it, with the time the run ended. The turn is written after the caller's `wait()` resolves, so a reply stamped at write time could come out later than the message the caller sent next, and a reader that orders records by time put that message before the answer to the previous one. This came in with 0.2.0, which began dating the user message by when `send` received it (#7).
