/**
 * Reading runtime state an earlier version left in the old location, for one minor version.
 *
 * The agent registry, the credential pool, the active personality and memory moved from the
 * project's `.loopzero/` (or from `LOOPZERO_HOME` itself) to `stateRoot(cwd)`. An install that ran an
 * earlier version has its state in the old place, and a store that only looked in the new one would
 * show that user an empty registry and an empty memory on upgrade.
 *
 * So a store asks {@link readableStatePath} which file to read. The rules:
 *
 *   - the new file exists: read it, say nothing;
 *   - only the old file exists: read it, and warn once per process through the diagnostics channel,
 *     naming both paths and the command that moves them;
 *   - neither exists: the new path, so a cold start reads nothing and writes to the right place.
 *
 * Nothing here writes, moves or deletes. A store writes to the new path only, so the old file stays
 * exactly as it was until the user moves it.
 *
 * Internal module, not part of the public API.
 */
import { existsSync } from "node:fs";

import { diagFailure } from "../diagnostics.js";

/** The command that moves the old files; it ships in the framework's CLI. */
const MIGRATE_COMMAND = "loopzero migrate layout";

let warned = false;

/**
 * Warn, once per process, that state was read from its old location.
 *
 * Once per process rather than once per file: every store points at the same command, and a run
 * that hydrates four stores should not print four near-identical paragraphs.
 *
 * Sent with `diagFailure`, not `diag`: with no sink installed `diag` drops the message, and a user
 * whose state is about to stop being read must see this. A host with a sink still receives it there.
 */
export function warnLegacyState(legacyPath: string, currentPath: string): void {
  if (warned) return;
  warned = true;
  diagFailure(
    `[loopzero-sdk] Read runtime state from its old location ${legacyPath}. ` +
      `It now belongs at ${currentPath}, and new writes go there; the old file is only read. ` +
      `Run \`${MIGRATE_COMMAND}\` to move it. The old location stops being read in a later minor version.`,
  );
}

/**
 * The file a store should READ: `currentPath` unless it is absent and `legacyPath` exists.
 *
 * Synchronous on purpose: callers resolve a path before an async read, and two `existsSync` calls
 * on a cold start are cheaper than threading a promise through every resolver.
 */
export function readableStatePath(currentPath: string, legacyPath: string): string {
  if (legacyPath === currentPath || existsSync(currentPath)) return currentPath;
  if (!existsSync(legacyPath)) return currentPath;
  warnLegacyState(legacyPath, currentPath);
  return legacyPath;
}

/** Test-only: let the next legacy read warn again. @internal */
export function _resetLegacyStateWarning(): void {
  warned = false;
}
