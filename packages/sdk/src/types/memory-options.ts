/**
 * Owner: `internal/memory/` (derived from the import graph, not declared).
 *
 * Option shapes of `MemorySettings` (`types/agent.ts`) that stand on their own: how the built-in
 * fact store is mirrored to memory adapters, and how the background reviewer runs. They moved here
 * from `agent.ts` to keep that module inside the G8 statement budget, and `agent.ts` re-exports
 * them so no importer changes.
 *
 * @public
 */

/**
 * How the built-in fact store is mirrored to memory adapters. See {@link MemorySettings.mirror}.
 *
 * @public
 */
export interface MemoryMirrorOptions {
  /** Write every fact the built-in store saves to each registered memory adapter. Default true when mirror is set. */
  write?: boolean;
  /** Where the <memory> block reads facts: "local" (default), or "adapters-first" with local as fallback. */
  recall?: "local" | "adapters-first";
}

/**
 * Options for {@link MemorySettings.review}.
 *
 * @public
 */
export interface MemoryReviewOptions {
  /** Review each finished turn. */
  after: "turn";
  /** Model for the reviewer. Default: the agent's model. */
  model?: string;
  /** Replaces the default review instructions. */
  instructions?: string;
}
