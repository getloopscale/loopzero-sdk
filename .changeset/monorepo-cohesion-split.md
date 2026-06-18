---
"@getloopscale/loopzero-sdk": major
---

Carve the non-Harness surface out of `@getloopscale/loopzero-sdk` (plan `monorepo-cohesion-split`). The SDK now ships only the Agent-AI Harness.

BREAKING (no retro-compat, authorized):
- Removed the `@getloopscale/loopzero-sdk/rag` sub-path export and the embedded `voice` module — they moved to standalone `@getloopscale/loopzero-rag` / `@getloopscale/loopzero-voice` packages (repos `loopzero-rag` / `loopzero-voice`). Import those packages instead.
- Decorator-first DX is no longer required of Harness features (ADR D431). `@getloopscale/loopzero-di` / `@getloopscale/loopzero-di-agent` / `@getloopscale/loopzero-orm` moved to `loopzero-backend-dx`, the gateway packages to `loopzero-gateways`, `@getloopscale/loopzero-react` to `loopzero-react`, and `@getloopscale/loopzero-skills-google-workspace` to the Skills pillar. Decorators remain available as an optional layer via the externally-published `@getloopscale/loopzero-di`.

The surviving `@getloopscale/loopzero-sdk-*` extension peer specifiers stay as semver ranges (`>=1.7.0`), satisfying the publish-readiness gate.
