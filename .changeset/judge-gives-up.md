---
"loopzero-sdk": patch
---

A goal no longer waits forever for its judge. `Agent.runUntil`, `GoalRunner` and `completionCheck` give a judgment two minutes, then count it as one that could not be read, and aborting `GoalOptions.signal` stops a judgment that is running. A provider that queued the request kept the stream alive, so neither a time limit nor the abort ended the wait.
