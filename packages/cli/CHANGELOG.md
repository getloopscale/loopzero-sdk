# Changelog

## 3.0.2

### Patch Changes

- a3ae640: Declare `repository` so these packages can publish with provenance.

  npm cross-checks a manifest's `repository.url` against the repository recorded in the signed
  provenance statement, and an empty value cannot match — the PUT is refused with E422 after the
  statement has been signed and written to the public transparency log. Six of the twelve publishable
  packages carried an empty field; it went unnoticed because nothing needed it until provenance was
  enabled, and because each package publishes independently, so the release run went red while the
  package everyone was watching succeeded.

  `directory` is set alongside the URL, so the registry links to each package rather than to the
  repository root.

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

- Updated dependencies [e080296]
- Updated dependencies [b9bf261]
- Updated dependencies [8790f70]
  - @getloopscale/loopzero-sdk@4.43.0

## 3.0.0

### Patch Changes

- Updated dependencies
  - @getloopscale/loopzero-sdk@4.0.0
  - @getloopscale/loopzero-acp@3.0.0

## 2.0.1

### Patch Changes

- SE38 (#116) — `loopzero init` scaffold templates (`minimal`, `ollama-local`,
  `telegram-bot`) now pin `zod@^4.0.0` instead of `^3.25.0`. The SDK imports the top-level
  `toJSONSchema` export (zod v4 only; under 3.25 it lives at `zod/v4`) and its peer already
  required `zod@^4`, so the old pin resolved to v3 and crashed a scaffolded project with
  `does not provide an export named 'toJSONSchema'` on the first `Tool.create`. A regression
  test derives the required major from the SDK's own `peerDependencies.zod` so a template can
  never drift below the peer again.
- Updated dependencies
  - @getloopscale/loopzero-sdk@3.7.0

## 2.0.0

### Patch Changes

- Updated dependencies
  - @getloopscale/loopzero-sdk@3.0.0
  - @getloopscale/loopzero-acp@2.0.0

## 1.0.0

### Patch Changes

- Updated dependencies [b9f30a6]
  - @getloopscale/loopzero-sdk@2.0.0
  - @getloopscale/loopzero-acp@1.0.0

## [Unreleased]

### Added

- `loopzero db` subcommand wrapping drizzle-kit (Plan `loopzero-orm-v1` Phase 6.5). Subcommands: `generate`, `migrate`, `studio`, `push`, `export-schema`, `check-schema-drift`. Schema commands consume `orm.config.ts` (default-exports `{ schema }`) and invoke `@getloopscale/loopzero-orm/schema-export` to emit JSON Schema 7 per entity to `.loopzero/schema/{entity}.schema.json`. `check-schema-drift` diffs fresh vs committed schemas and exits 1 on drift — wires into CI as a polyglot-safety gate.

## 2.0.0

### Patch Changes

- Updated dependencies
  - @getloopscale/loopzero-sdk@1.3.0
  - @getloopscale/loopzero-acp@2.0.0

## 1.0.0

### Patch Changes

- Updated dependencies
  - @getloopscale/loopzero-sdk@1.2.0
  - @getloopscale/loopzero-acp@1.0.0

## [Unreleased]

### Added (`loopzero tasks` — observable async work registry, ADRs D361-D374)

- New top-level subcommand `loopzero tasks {list|inspect|cancel}` reads the
  `JsonFileTaskStore` at `$LOOPZERO_HOME/tasks/` (fallback: `cwd/.loopzero/tasks`).
  Reports CLI exit codes: 0 success, 2 permission/IO, 3 invalid id grammar,
  4 task not found.
- `loopzero tasks list [--state S] [--kind K] [--json]` — table or JSON view.
- `loopzero tasks inspect <id> [--json]` — full handle dump.
- `loopzero tasks cancel <id> [--reason R]` — cross-process best-effort cancel via
  the `cancelRequested` flag on the JSON-backed handle. The owning Node process
  (the one that submitted the task) honors the flag at the next checkpoint
  (EC-7). Queued tasks transition directly to `cancelled`. Terminal tasks
  print `task already terminal` and exit 0.
- 12 unit tests under `tests/commands/tasks.test.ts` covering fresh-install
  ENOENT (EC-6), invalid id grammar, not-found, and the 3 cancel paths.

### Added (`loopzero acp` — ACP server adapter, ADRs D349-D360)

- New top-level subcommand `loopzero acp` launches a stdio ACP server pointing at
  the entry file's default-exported `SDKAgent` or factory. Used by Zed,
  Cursor, Claude Desktop, and any [Agent Client Protocol](https://agentclientprotocol.com)
  host.
- `--entry <path>` reuses the same resolver as `loopzero dev` (D357). Default:
  `src/index.ts` or `package.main`.
- `--permission ask|auto|deny` controls tool gate (default `ask`). `--trusted-tools`
  bypass list. `--permission-timeout-ms` overrides the 60 s default (EC-2 absorbed).
- CJS/ESM interop fallback (`mod.default ?? mod`) so consumers using
  `module.exports = factory` work without contortions (EC-4).
- `@getloopscale/loopzero-acp` listed as an OPTIONAL peer dependency — install only when you
  need the subcommand: `npm i @getloopscale/loopzero-acp`.
- 4 new tests in `tests/commands/acp.test.ts` covering entry resolution, default
  export fallback, permission flag validation.

### Added (Roadmap v1.4 #5 — `loopzero setup gworkspace`, ADRs D340-D348)

- New top-level subcommand `loopzero setup <domain>` (ADR D346) with `gworkspace`
  as the first concrete domain. Future domains follow the same pattern.
- `packages/cli/src/commands/setup.ts` + `packages/cli/src/setup/gworkspace.ts` —
  walkthrough that validates `~/.google-mcp/credentials.json` BEFORE delegating
  to upstream `npx google-workspace-mcp setup` + `accounts add`.
- EC-1 (MUST FIX): rejects Web-type OAuth client up-front with actionable error.
- EC-2: rejects malformed JSON with parse-error message.
- EC-3: `--probe` mode caps each upstream call at 10s.
- Path-traversal guard on `--credentials-path` (D80 pattern).
- 8 new tests in `tests/setup/` (credentials-check + dispatch).

### Added (T0.1 — workspace scaffolding, Adoption Roadmap #1)

- New workspace package `@getloopscale/loopzero-cli` — developer CLI for `@getloopscale/loopzero-sdk`.
- `bin: loopzero` registered; executable shim at `src/bin/loopzero.ts`.
- Programmatic API: `main(argv): Promise<number>` returns exit code.
- Build-time constants `SDK_VERSION` / `CLI_VERSION` injected via tsup
  `define` (EC-L fix — never `workspace:*` in scaffolded projects).
- `"files": ["dist", "templates", "README.md", ...]` in package.json
  (EC-C MUST FIX — ensures templates ship in the published tarball).
- Smoke tests + tarball-contents guard.

Subcommand surface (`init`, `dev`, `inspect`, `eval`) ships in T1.1-T5.1.
