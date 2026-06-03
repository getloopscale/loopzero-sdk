---
"@getloopscale/loopzero-di-agent": minor
---

Initial release of `@getloopscale/loopzero-di-agent` — agent-first DI integration for `@getloopscale/loopzero-di`.

Ships `@InjectAgent()` parameter decorator + `createAgentProvider()` factory helper that produces a REQUEST-scoped `Agent` (from `@getloopscale/loopzero-sdk`) factory provider. Each HTTP request handled inside `container.runInRequest(...)` gets an isolated Agent instance automatically — the wedge that differentiates `@getloopscale/loopzero-di` from generic DI containers.

Peer deps: `@getloopscale/loopzero-di`, `@getloopscale/loopzero-sdk`, `reflect-metadata`.
