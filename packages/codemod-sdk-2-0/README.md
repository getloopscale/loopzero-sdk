# @getloopscale/loopzero-codemod-sdk-2-0

> ## ⚠️ DEPRECATED — DO NOT USE (archived 2026-07-09)
>
> This codemod migrates imports for a **`@getloopscale/loopzero-sdk` → `@getloopscale/loopzero-sdk-core`
> rename that was ABANDONED.** SDK 2.0 shipped keeping the name `@getloopscale/loopzero-sdk`
> (currently `@getloopscale/loopzero-sdk@2.20.0`), and **`@getloopscale/loopzero-sdk-core` does not exist on
> npm** (returns 404). Running this codemod would rewrite your imports to a
> non-existent package and **break your build**. It has zero real consumers and
> is kept only as a historical artifact. Do not run it.

Migration codemod for the `@getloopscale/loopzero-sdk` → `@getloopscale/loopzero-sdk-core`
rename (SDK 2.0 cohort cutover).

## What it does

Walks your project + rewrites:

- **package.json**: renames `@getloopscale/loopzero-sdk` key in
  `dependencies` / `devDependencies` / `peerDependencies` /
  `optionalDependencies` (preserves the version constraint).
  Also renames `peerDependenciesMeta` key when present.
  If the package.json's own `name` field is `@getloopscale/loopzero-sdk`,
  renames that too.

- **Source imports**: rewrites `@getloopscale/loopzero-sdk` → `@getloopscale/loopzero-sdk-core`
  in `*.ts`, `*.tsx`, `*.mts`, `*.cts`, `*.js`, `*.mjs`, `*.cjs`
  files. Uses negative-lookahead so sub-packages
  (`@getloopscale/loopzero-sdk-memory`, `-budget`, `-cache`, `-handoff`, `-tools`)
  are **NEVER** touched.

- **Documentation**: rewrites `@getloopscale/loopzero-sdk` in `*.md` files with
  the same negative-lookahead invariant.

Skips: `node_modules`, `dist`, `build`, `.next`, `.git`, `coverage`,
`.turbo`, `.vitest-cache`, `.pnpm-store`. Files > 1 MB skipped.

## Usage

```bash
# Dry-run (default) — reports what would change without modifying
npx @getloopscale/loopzero-codemod-sdk-2-0

# Apply changes
npx @getloopscale/loopzero-codemod-sdk-2-0 --write

# Apply + preserve .bak per modified file
npx @getloopscale/loopzero-codemod-sdk-2-0 --write --backup

# Target a different directory
npx @getloopscale/loopzero-codemod-sdk-2-0 --root path/to/project
```

## Recommended flow

1. Commit any uncommitted work.
2. Run dry-run + inspect the report:
   ```bash
   npx @getloopscale/loopzero-codemod-sdk-2-0
   ```
3. Apply with backup:
   ```bash
   npx @getloopscale/loopzero-codemod-sdk-2-0 --write --backup
   ```
4. Update your peerDep version constraint manually if you pinned
   `@getloopscale/loopzero-sdk` to a `1.x` version:
   ```diff
   - "@getloopscale/loopzero-sdk-core": ">=1.7.0"
   + "@getloopscale/loopzero-sdk-core": "^2.0.0"
   ```
5. Reinstall:
   ```bash
   pnpm install   # or npm install / yarn install
   ```
6. Run your test suite. If everything passes, commit + drop the
   `.bak` files:
   ```bash
   find . -name "*.bak" -delete
   git add -A
   git commit -m "migrate to @getloopscale/loopzero-sdk-core (SDK 2.0)"
   ```

## What changed in SDK 2.0

- Package renamed `@getloopscale/loopzero-sdk` → `@getloopscale/loopzero-sdk-core`.
- Major bumped to 2.0.0.
- Memory subsystem extracted to `@getloopscale/loopzero-sdk-memory` (Stage 3
  source-move). sdk-core's public `Memory` class + `migrateSqliteToLance`
  wrapper routes through it when installed; falls back to legacy
  internal copy when absent (Stage 4 optional-peer routing).
- Budget / cache / handoff / tools subsystems were extracted earlier
  (Phases 2-5) — no code change needed in this rename.

## Behavioral invariants the codemod preserves

The codemod does **not**:

- Touch sub-package specifiers (`@getloopscale/loopzero-sdk-memory`, etc.).
- Modify lockfiles (run your package manager's install command
  after migration).
- Bump the version constraint (operator step — needed only if
  you previously pinned `@getloopscale/loopzero-sdk@^1.x.x`).
- Run tests (you run them after).

## License

Apache-2.0.
