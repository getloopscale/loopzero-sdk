---
"loopzero-sdk": patch
---

Resuming a paused subagent call now checks the child's decisions at the send. They must match the calls the child is waiting on, and each `resumeData` must fit the child tool's `resumeSchema`, at every depth. A bad resume rejects with `ConfigurationError` (`tool_decision_unknown`, `tool_decision_missing` or `tool_resume_data_invalid`) before anything is written, and the call stays paused. Before, the send accepted it, the child refused it, and the parent received the child's error as the call's result, so the paused call was lost. ([#199](https://github.com/getloopscale/loopzero-sdk/issues/199))
