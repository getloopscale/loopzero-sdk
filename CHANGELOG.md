# Changelog

Workspace-level changes for the `loopzero-sdk` monorepo. Per-package changes live in each package's `CHANGELOG.md`.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added
- Initial workspace structure: pnpm workspaces, Biome 2.4, Changesets, tsup 8, Vitest 3, TypeScript 5.8+, Node 22.12+ engines (initial scaffold).
- `@getloopscale/sdk` package skeleton at `packages/sdk/` (initial scaffold).
- `runtime/packages/*` integrated as workspace children via `pnpm-workspace.yaml` (initial scaffold).
- `docs.md` locked as the canonical public API contract (initial scaffold).
- `docs/` folder with human-friendly documentation: getting-started, concepts, guides (cron, MCP, subagents, hooks, errors, resource management), reference, and development guide for contributors (initial scaffold).
- `PITCH.md` at workspace root: landing-page copy for `@getloopscale/sdk` using the LoopZero aspirational voice (explicit exception authorized 2026-05-15).
- README: `## Memory, context, and skills` section, consolidated `## Status` section, `Context` / `Memory` / `Skills` entries in the Core concepts table, and the "Most agent SDKs ship open; most agent runtimes don't" differentiator line in `## Why @getloopscale/sdk`.
- README HERO + intro rewritten in the LoopZero aspirational voice; `## What you'd ship` section and `## How it works` DEEP DIVE delimiter inserted before `## Installation`. Everything below the delimiter remains technical-direct.
- `CLAUDE.md`: `## Voice and Tone` section formalizes the adoption of the LoopZero aspirational voice for LoopZero-SDK public surfaces (README HERO/BODY, `PITCH.md`, future launch material). `docs.md`, the DEEP DIVE layer of the README, ADRs, and this file stay technical-direct.

### Changed
- License standardized to **Apache-2.0** (was MIT). Aligns all getloopscale open-core pillars under a single license — see root `CLAUDE.md` strategic review of 2026-05-14.
- `pi/` and `cookbook/` moved under `referencia/` as read-only reference material; `pnpm-workspace.yaml` and `biome.json` updated to exclude `referencia/**` from workspace and lint targets.
- Root `CLAUDE.md` (`/home/user/Projetos/getloopscale/CLAUDE.md`) `## Voice and Tone — sub-project scoped` updated to recognize LoopZero-SDK as an adopter of the aspirational voice (strategic review 2026-05-15). LoopZero-SDK removed from the "technical-direct only" list.

### Fixed
- README link to the local agent runtime pointed at `./runtime` (workspace path that no longer exists after the move under `referencia/`); now points at `./referencia/runtime`.
