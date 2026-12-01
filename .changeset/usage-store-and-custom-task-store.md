---
"loopzero-sdk": minor
---

Add two storage seams so an external store can hold more than sessions.

- `local.usageStore` takes a `UsageRecordStore`: after every run that reported usage, the agent appends one `RunUsageRecord` (run id, agent, model, status, token usage, cost). The append is best-effort, like a session append, and a failure is reported on the diagnostics channel. The agent never disposes the store.
- `Task.configure({ customStore })` runs the task registry on a `TaskStore` the caller built. The `TaskStore` interface is now exported from `loopzero-sdk` as well as `loopzero-sdk/task-store`.
