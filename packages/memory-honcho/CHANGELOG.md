# Changelog

## 3.0.1

### Patch Changes

- 8790f70: Refuse a `workspace:` range before it can reach npm.

  Five of this repo's twelve publishable packages declare internal dependencies as `workspace:^`, which
  is correct on disk and becomes an unrecoverable defect if the publish goes out through a tool that
  does not rewrite it: `pnpm` resolves the protocol while packing, `npm` ships the manifest verbatim.
  A version published that way fails to install for everyone and cannot be corrected — only
  deprecated.

  Every publishable package now runs the guard in `prepublishOnly`, so it fires whichever way the
  publish is invoked, and `pnpm release` runs it once across the repo before `changeset publish`.

  Note for anyone reading a published manifest: the `prepublishOnly` entry points at a path inside
  this repository. It never runs for a consumer — the hook only fires when the package itself is
  published — and guarding the entry point that a hand-run `npm publish` actually uses was worth the
  cosmetic wart of shipping the line.

## 3.0.0

### Patch Changes

- Updated dependencies
  - @getloopscale/loopzero-sdk@4.0.0

## 2.0.0

### Patch Changes

- Updated dependencies
  - @getloopscale/loopzero-sdk@3.0.0

## 1.0.0

### Patch Changes

- Updated dependencies [b9f30a6]
  - @getloopscale/loopzero-sdk@2.0.0

## 2.0.0

### Patch Changes

- Updated dependencies
  - @getloopscale/loopzero-sdk@1.3.0

## 1.0.0

### Patch Changes

- Updated dependencies
  - @getloopscale/loopzero-sdk@1.2.0

## 0.1.0

### Added

- Initial release. Implements `MemoryAdapter` (ADR D141) over `@honcho-ai/sdk@^2.1`.
- `honchoMemory(options)` factory.
- `write` → `session.addMessages([peer.message(text)])`.
- `recall` → `peer.chat(query, { session })` → ONE synthesized fact (EC-J).
- EC-D: session keys namespaced under userId to prevent cross-user leak.
- EC-B: `MemoryId` prefix validation in `delete`.
- AGPL-3.0 self-host disclosure in README.
