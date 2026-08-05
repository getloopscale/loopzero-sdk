/**
 * Path resolution for SDK state files (ADR D60).
 *
 * LoopZero anchors state at `<cwd>/.loopzero/` by default (per-cwd). An
 * optional `LOOPZERO_HOME` environment variable overrides this, enabling
 * test isolation, profile switching, and multi-tenant deployments.
 *
 * Rules:
 *   - `getLoopZeroHome(cwd)` is the canonical resolver **for cwd-anchored state**. Never hardcode
 *     `path.join(cwd, ".loopzero")` in callers — use this function so tests
 *     and overrides stay consistent.
 *
 *     M94 — this comment said "the ONLY canonical resolver", and stopped being true: the
 *     transcript gained `transcriptRoot()`, which is **home-anchored** (`~/.loopzero`) with the same
 *     `LOOPZERO_HOME` override. The two defaults differ on purpose — unifying would move the
 *     transcript of everyone who does NOT set the variable, which is a data migration and not a
 *     re-export.
 *
 *     A consequence worth writing down: **without `LOOPZERO_HOME` the state stays split in two**
 *     — registry in `<cwd>/.loopzero`, transcript in `~/.loopzero`. M94 unifies only for those who set
 *     the variable. Unifying both defaults is another milestone's work.
 *   - `getProfilesRoot()` is intentionally home-anchored (not affected by
 *     `LOOPZERO_HOME`) so `loopzero profile list` discovers all profiles
 *     regardless of which is active.
 *   - `displayLoopZeroHome(cwd)` returns a human-readable path for logs.
 *
 * @internal
 */

import { homedir } from "node:os";
import { join } from "node:path";

const LOOPZERO_DIR_NAME = ".loopzero";

/**
 * Resolve the active LoopZero state directory.
 *
 * Returns the value of `LOOPZERO_HOME` env var if set (and non-empty after
 * trim); otherwise returns `<cwd>/.loopzero`.
 *
 * @internal
 */
export function getLoopZeroHome(cwd: string): string {
  const override = process.env.LOOPZERO_HOME?.trim();
  if (override !== undefined && override.length > 0) {
    return override;
  }
  return join(cwd, LOOPZERO_DIR_NAME);
}

/**
 * Profiles root is ALWAYS at `~/.loopzero/profiles/`, regardless of
 * `LOOPZERO_HOME`. This lets `loopzero profile list` see all profiles
 * regardless of which one is currently active.
 *
 * @internal
 */
export function getProfilesRoot(): string {
  return join(homedir(), LOOPZERO_DIR_NAME, "profiles");
}

/**
 * Human-readable LoopZero home for log/print output. Collapses `$HOME` to
 * `~` when applicable. NEVER used for `fs.*` calls — use `getLoopZeroHome`
 * for those.
 *
 * @internal
 */
export function displayLoopZeroHome(cwd: string): string {
  const resolved = getLoopZeroHome(cwd);
  const home = homedir();
  if (resolved === home) return "~";
  if (resolved.startsWith(`${home}/`)) {
    return `~${resolved.slice(home.length)}`;
  }
  return resolved;
}
