---
"loopzero-sdk": patch
---

An approval is no longer lost when the process dies right after it. A durable turn (`AgentOptions.runLeases`) writes the decisions of `toolDecisions` to the session before it runs the calls, so `recoverAgentRuns` goes on with them: an approved call of an `idempotent` tool runs again, any other approved call tells the model it was interrupted, and a denied one stays denied. Before, the recovery answered that the call still waited for a decision, and the turn never ended.
