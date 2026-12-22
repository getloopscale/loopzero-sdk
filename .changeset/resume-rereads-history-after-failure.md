---
"loopzero-sdk": patch
---

`Agent.resume` reads the history again after a resume whose history read failed (#220). The failed read left the session marked as loaded, so the next resume of that agent in the same process answered without the history and appended the turn on top of it.
