/**
 * Path resolution for SDK state files (ADR D60).
 *
 * Two levels, and one question each:
 *
 *   - `loopzeroConfigRoot(cwd)` is the project's own `<cwd>/.loopzero`: what a person writes and
 *     commits (rules, skills, hooks, personalities, MCP servers). Never moved by any variable.
 *   - `userRoot()` is the user level: `LOOPZERO_HOME` when set, `~/.loopzero` otherwise. It holds the
 *     user's own configuration (`mcp.json`, personalities), caches, MCP tokens and, under
 *     `projects/`, the runtime state of every project.
 *   - `stateRoot(cwd)` is where a project's RUNTIME state lives: the agent registry, the credential
 *     pool, the active personality, memory and session transcripts. `LOOPZERO_STATE_DIR` when set,
 *     `<userRoot>/projects/<encoded cwd>` otherwise. A run never writes into the project for these.
 *   - `legacyStateRoot(cwd)` is where that state lived before, kept only so a store can READ a file an
 *     earlier version left there (see `legacy-state.ts`). Nothing writes to it.
 *   - `getProfilesRoot()` is intentionally home-anchored (not affected by `LOOPZERO_HOME`) so
 *     `loopzero-sdk profile list` discovers all profiles regardless of which is active.
 *   - `displayLoopZeroHome(cwd)` returns `stateRoot(cwd)` shortened for logs.
 *
 * Internal module, not part of the public API, except where `src/persistence.ts` re-exports a name.
 */

import { homedir } from "node:os";
import { join } from "node:path";

import {
  adaptersForSurface,
  type CompatSourceDeclaration,
  type CompatSurface,
  LOOPZERO_DIR_LITERAL,
} from "../runtime/compat/foreign-config-sources.js";

// The directory names live with the dialect registry that owns them — a name is one third of what a
// configuration dialect is, and keeping the three together is what stops the next one shipping
// without its runtime contract (#522).

/**
 * The value of an environment variable naming a directory, or `undefined` when it is unset or blank.
 *
 * Blank counts as unset on purpose: `LOOPZERO_HOME=""` taken literally resolves to a CWD-relative
 * path, and `"   "` to a directory named three spaces. Neither is a location anyone meant.
 */
function directoryFromEnv(name: "LOOPZERO_HOME" | "LOOPZERO_STATE_DIR"): string | undefined {
  const value = process.env[name]?.trim();
  return value !== undefined && value.length > 0 ? value : undefined;
}

/** Claude Code path convention: cwd with every non-alphanumeric replaced by `-`. */
export function encodeProjectDir(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, "-");
}

/**
 * The user-level root: `LOOPZERO_HOME` when set (trimmed, used verbatim), `~/.loopzero` otherwise.
 *
 * This is the only thing `LOOPZERO_HOME` means. It used to also relocate cwd-anchored state; that
 * state now lives under {@link stateRoot}, which sits below this root by default.
 *
 * Read on every call, so a change to the variable takes effect immediately. Creates nothing.
 *
 * Public: exported from `loopzero-sdk/persistence`.
 */
export function userRoot(): string {
  return directoryFromEnv("LOOPZERO_HOME") ?? join(userHome(), LOOPZERO_DIR_LITERAL);
}

/**
 * The home directory, read from the environment on every call: `USERPROFILE` on Windows, `HOME`
 * elsewhere, which is the variable `os.homedir()` itself prefers on each platform, then
 * `os.homedir()`.
 *
 * Reading the variable first matters inside a worker thread, where `process.env` is a JS-level copy
 * and `os.homedir()` reads the real process environment. The MCP token store established this rule
 * (its docblock in `mcp/token-storage.ts` has the measurements) and now resolves through here.
 */
function userHome(): string {
  const fromEnv =
    process.platform === "win32" ? process.env.USERPROFILE?.trim() : process.env.HOME?.trim();
  return fromEnv !== undefined && fromEnv.length > 0 ? fromEnv : homedir();
}

/**
 * Where a project's runtime state lives.
 *
 * `LOOPZERO_STATE_DIR` when set, used verbatim and for every cwd: it is meant for a server or a
 * container whose home is ephemeral and which runs one project. Otherwise
 * `<userRoot>/projects/<encoded cwd>`, the directory session transcripts have always used, so the
 * transcripts of an existing install stay where they are.
 *
 * `cwd` is encoded as given, not resolved, for the same reason: it is the key the transcripts were
 * written under, and resolving it here would move them for any caller that passed a relative path.
 *
 * Read on every call. Creates nothing; the caller owns the `mkdir`.
 *
 * Public: exported from `loopzero-sdk/persistence`.
 */
export function stateRoot(cwd: string): string {
  return (
    directoryFromEnv("LOOPZERO_STATE_DIR") ?? join(userRoot(), "projects", encodeProjectDir(cwd))
  );
}

/**
 * Where an earlier version put the cwd-anchored state that now lives under {@link stateRoot}:
 * `LOOPZERO_HOME` when set, `<cwd>/.loopzero` otherwise.
 *
 * Only for READING a file that version left behind, through `legacy-state.ts`. Writing here is the
 * pollution the move exists to end, so no store takes a write path from this function.
 */
export function legacyStateRoot(cwd: string): string {
  return directoryFromEnv("LOOPZERO_HOME") ?? join(cwd, LOOPZERO_DIR_LITERAL);
}

/**
 * The project's own configuration root: `<cwd>/.loopzero`, always — never `LOOPZERO_HOME`.
 *
 * Runtime state lives under {@link stateRoot}, never here. A project's
 * CONFIGURATION belongs to the repository: hooks, MCP servers, context sources, subagents, the
 * personality a project declares, all committed to git and shared by a team. Following the
 * override for any of them would move where a project's declared capabilities come from — a
 * behaviour change wearing the costume of a refactor, which is exactly what this function exists
 * to make impossible to do by accident: every config-class reader calls this instead of writing
 * `join(cwd, ".loopzero")` by hand.
 *
 * NOT for the `.claude/`-style foreign roots {@link adaptersForSurface} adds — those are additive,
 * opt-in, and each has its own directory name.
 *
 * Semver-exempt: reachable via the `loopzero-sdk/internal/persistence` sub-path, which the package
 * declares in `exports` but does NOT cover with its semver contract.
 */
export function loopzeroConfigRoot(cwd: string): string {
  return join(cwd, LOOPZERO_DIR_LITERAL);
}

/**
 * Every directory a project's configuration may be read from, in precedence order.
 *
 * `.loopzero` first — via {@link loopzeroConfigRoot}, so it is NEVER affected by `LOOPZERO_HOME` for
 * the reason documented there — then `.claude`. The order is the whole contract: a project that
 * declares a skill, agent or rule in both means the explicit namespace to win, and a caller merging
 * these roots must therefore keep the FIRST occurrence of a name rather than the last.
 *
 * `.claude` is read because the formats already agree and only the location did not. Measured
 * 2026-08-26: the SKILL.md frontmatter this SDK requires (`name` + `description`) is exactly what
 * the CLI writes, its hook config is the same JSON shape, and 59 of the CLI's agent declarations
 * parse here unchanged. A repository set up for the CLI was failing on the directory name alone.
 *
 * NOT a rename of `.loopzero`, and not a migration. Both are read, so nothing that works today stops
 * working — which is why this returns a LIST and not a single resolved answer.
 *
 * Creates nothing and checks nothing; either path may not exist, and the caller owns that.
 *
 * Semver-exempt: reachable via the `loopzero-sdk/internal/persistence` sub-path, which the package
 * declares in `exports` but does NOT cover with its semver contract.
 */
export function projectConfigRoots(
  cwd: string,
  sources: readonly CompatSourceDeclaration[],
  surface: CompatSurface,
): string[] {
  const own = nativeAdmitsSurface(sources, surface) ? [loopzeroConfigRoot(cwd)] : [];
  return [
    ...own,
    ...adaptersForSurface(foreignOnly(sources), surface).map((a) => join(cwd, a.dirName)),
  ];
}

/** The kind a consumer names to declare THIS package's own root. */
const NATIVE_KIND = "loopzero";

/**
 * #631 — whether the native root contributes `surface`.
 *
 * Undeclared means every surface, which is what this function returned unconditionally before and
 * is what every existing caller gets. A consumer that names the kind is opting into the same
 * per-surface contract a foreign dialect already has, and the defaults match on purpose: a bare
 * string admits everything, an object admits exactly what its `import` lists. Two vocabularies that
 * look identical and disagree about the default would be worse than one.
 *
 * The asymmetry this closes had a measured cost. `hookConfigCandidates` reads `settings.json` from
 * every root, so a consumer keeping its own configuration in `.loopzero/settings.json` had that
 * file's `hooks` key executed by this package, and `settingSources` gave it no way to decline: it
 * grants a foreign dialect per SOURCE, not per surface, so dropping `claude-code` to avoid its
 * hooks would also drop its skills, agents and rules.
 */
function nativeAdmitsSurface(
  sources: readonly CompatSourceDeclaration[],
  surface: CompatSurface,
): boolean {
  const declared = sources.filter((s) => (typeof s === "string" ? s : s.kind) === NATIVE_KIND);
  if (declared.length === 0) return true;
  return declared.some((s) => (typeof s === "string" ? true : (s.import ?? []).includes(surface)));
}

/**
 * The native declaration is consumed here and must not reach `adaptersForSurface`, which resolves
 * kinds to FOREIGN adapters. It would be dropped there as unrecognised — harmlessly, today — but
 * relying on that would make this behaviour depend on another function failing to find something,
 * which is the kind of coupling that breaks the moment an adapter of that name is added.
 */
function foreignOnly(
  sources: readonly CompatSourceDeclaration[],
): readonly CompatSourceDeclaration[] {
  return sources.filter((s) => (typeof s === "string" ? s : s.kind) !== NATIVE_KIND);
}

/**
 * Every directory that may hold a plugin BUNDLE contributed by the Claude Code CLI.
 *
 * A CLI plugin is not a JS entry point — it is a folder whose `skills/` and `agents/` are what it
 * exists to provide. Measured 2026-08-26 on an installed one: seven agents and three skills beside
 * a manifest in `.claude-plugin/plugin.json`. Parsing that manifest and stopping there produced a
 * plugin that loaded and did nothing.
 *
 * Project-scoped deliberately. The CLI also keeps plugins under `~/.claude/plugins/cache`, behind
 * its own installer and enable/disable state — reproducing that is an installation system, not
 * reading a project's configuration, and guessing at someone's enablement would run code they
 * turned off.
 */
export function pluginBundleRoots(
  cwd: string,
  sources: readonly CompatSourceDeclaration[],
): string[] {
  // Always the `plugins` surface, including when the caller wants the SKILLS a bundle carries.
  // A bundle is code, and its skills arrive attached to it: admitting `skills` alone must not
  // reach inside a foreign plugin directory, or the narrower permission would silently grant the
  // wider one. `skills-manager` and `subagents-loader` both read bundle contents and both go
  // through here, so the rule holds in one place rather than three.
  return projectConfigRoots(cwd, sources, "plugins").map((root) => join(root, "plugins"));
}

/**
 * The directory holding every profile: always `~/.loopzero/profiles`, from `os.homedir()`.
 *
 * Deliberately NOT affected by `LOOPZERO_HOME`, which is the one thing to remember about it. If it
 * followed the override, a session pointed at one profile would only be able to see that profile,
 * and `loopzero-sdk profile list` could never enumerate the rest. Profiles are the thing the override
 * switches between, so their index cannot live behind it.
 *
 * Takes no `cwd` for the same reason. Creates nothing; the path may not exist.
 *
 * Public: exported from `loopzero-sdk/persistence` (also reachable from the semver-exempt
 * `loopzero-sdk/internal/persistence`).
 */
export function getProfilesRoot(): string {
  return join(homedir(), LOOPZERO_DIR_LITERAL, "profiles");
}

/**
 * The same path `stateRoot(cwd)` returns, shortened for display: the home directory prefix
 * collapses to `~`, so `/home/ada/.loopzero` prints as `~/.loopzero`.
 *
 * For humans only — log lines, CLI output, error messages. The result is NOT a usable path: `~`
 * is a shell convention that `fs` does not expand, so passing this to a filesystem call resolves
 * a literal directory named `~` relative to the process cwd. Use `stateRoot` for anything
 * that touches disk.
 *
 * Collapsing is a prefix match on the home directory followed by a literal `/`, so a sibling like
 * `/home/adalovelace` is left alone even though `/home/ada` is a string prefix of it. A path
 * outside the home directory comes back unchanged — and so does a Windows path, where the
 * separator is a backslash and the prefix test therefore never matches.
 *
 * Semver-exempt: reachable via the `loopzero-sdk/internal/persistence` sub-path, which the package
 * declares in `exports` but does NOT cover with its semver contract.
 */
export function displayLoopZeroHome(cwd: string): string {
  const resolved = stateRoot(cwd);
  const home = homedir();
  if (resolved === home) return "~";
  if (resolved.startsWith(`${home}/`)) {
    return `~${resolved.slice(home.length)}`;
  }
  return resolved;
}
