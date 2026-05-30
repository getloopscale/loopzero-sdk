---
"@getloopscale/di-agent": minor
---

Initial release of `@getloopscale/di-agent` — agent-first DI integration for `@getloopscale/di`.

Ships `@InjectAgent()` parameter decorator + `createAgentProvider()` factory helper that produces a REQUEST-scoped `Agent` (from `@getloopscale/sdk`) factory provider. Each HTTP request handled inside `container.runInRequest(...)` gets an isolated Agent instance automatically — the wedge that differentiates `@getloopscale/di` from generic DI containers.

Peer deps: `@getloopscale/di`, `@getloopscale/sdk`, `reflect-metadata`.
