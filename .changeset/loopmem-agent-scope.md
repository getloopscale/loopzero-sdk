---
"loopzero-memory-loopmem": minor
---

The adapter reaches LoopMem's agent and session scopes, categories, listing and `reflect`. The `scope` option makes `write` and `recall` use `ctx.agentId` or `ctx.sessionId` instead of `ctx.userId`. `LoopMemAdapter`, now exported, adds `remember(scope, text, { category, infer, metadata, expiresAt, idempotencyKey })`, `listScope(scope, { category, limit, includeInvalid })`, which leaves out the memories a newer one replaced unless asked, `reflect(scope)` and `forget(memoryId)`. An agent's standing instructions can then live in its own scope, under a category every run lists. `loopmemStandingNotes({ baseUrl, apiKey, agentId })` is a plugin that adds the current notes of the `instructions`, `index` and `reported` categories in the agent's scope to the context of every run, so an agent declares it and keeps no memory code of its own.
