---
"@getloopscale/loopzero-sdk": minor
---

Carve the non-Harness surface out of `@getloopscale/loopzero-sdk` (plan `monorepo-cohesion-split`).

BREAKING (no retro-compat, authorized): the `@getloopscale/loopzero-sdk/rag` sub-path export and the embedded `voice` module are removed — they moved to standalone `@getloopscale/loopzero-rag` / `@getloopscale/loopzero-voice` packages (repos `loopzero-rag` / `loopzero-voice`). Decorator-first DX is no longer required of Harness features (ADR D431); `@getloopscale/loopzero-di` / `@getloopscale/loopzero-di-agent` / `@getloopscale/loopzero-orm` moved to `loopzero-backend-dx`, the gateway packages to `loopzero-gateways`, `@getloopscale/loopzero-react` to `loopzero-react`, and `@getloopscale/loopzero-skills-google-workspace` to the Skills pillar. The SDK now ships only the Agent-AI Harness. Remaining `@getloopscale/loopzero-sdk-*` peer specifiers normalized to `workspace:^`.

Tagged `minor`; the release owner may elect `major` given the public sub-path removal.
