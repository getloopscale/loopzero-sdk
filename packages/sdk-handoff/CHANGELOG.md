# Changelog

All notable changes to `@getloopscale/loopzero-sdk-handoff` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

(No unreleased changes.)

## [0.1.0] — 2026-06-08

### Added

- Initial extraction from `@getloopscale/loopzero-sdk@1.7.0` `src/handoff.ts` + `internal/handoff/` + `types/handoff.ts`.
- Public API: `Handoff.create(target, opts?)`, `Handoff.asPlugin({ targets, maxHandoffDepth? })`, `handoffTo(agent, opts?)`.
- Errors (loop protection): `HandoffLoopError`, `HandoffPairLoopError`, `HandoffSelfReferenceError`, `HandoffReceiverDisposedError`, `HandoffNameCollisionError`.
- Sub-path `@getloopscale/loopzero-sdk-handoff/internal/tool-injector` — used by `@getloopscale/loopzero-sdk` to lazy-load the dispatcher when consumers use the transitional `Agent.create({ handoffs: [...] })` option.
- Peer-deps: `@getloopscale/loopzero-sdk@>=1.7.0`, `zod@^3.25.0 || ^4.0.0`.

### Notes

- The `Handoff.asPlugin()` factory is the **preferred** API in 2.x. The legacy `Agent.create({ handoffs: [...] })` option still works while `@getloopscale/loopzero-sdk-handoff` is installed (optional peer model), but the codemod marks every call site with a `CODEMOD` comment. Plan removes the option in the 2.0.0 cohort bump.
- Inline `to-json-schema.ts`: sdk-handoff/src/internal/to-json-schema.ts is a 126-LOC duplicate of `@getloopscale/loopzero-sdk` `internal/zod/to-json-schema.ts`. Reason: rollup-plugin-dts emits incomplete declaration files for newly-added internal/ barrels in `@getloopscale/loopzero-sdk` (consistent bug — affected observability, security; would affect zod too). Inlining sidesteps the bug AND keeps sdk-handoff self-contained.
