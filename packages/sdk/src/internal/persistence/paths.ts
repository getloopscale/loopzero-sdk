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
 *     M94 — este comentário dizia "the ONLY canonical resolver", e deixou de ser verdade: o
 *     transcript ganhou `transcriptRoot()`, que é **home-ancorado** (`~/.loopzero`) com o mesmo
 *     override por `LOOPZERO_HOME`. Os dois defaults diferem de propósito — unificar moveria o
 *     transcript de todo mundo que NÃO define a variável, que é uma migração de dados e não um
 *     re-export.
 *
 *     Consequência que merece estar escrita: **sem `LOOPZERO_HOME` o estado segue partido em dois**
 *     — registry em `<cwd>/.loopzero`, transcript em `~/.loopzero`. O M94 unifica só para quem define
 *     a variável. Unificar os dois defaults é trabalho de outro milestone.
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
