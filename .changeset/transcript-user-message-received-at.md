---
"loopzero-sdk": patch
---

A session transcript dates a user message with the time `send` received it. The record used to carry the time the turn was written, after the reply, so the user message was stamped later than the assistant answer it caused. This holds for every `SessionStore`, since each one keeps the record as written. Transcripts written before this change read as before.
