/**
 * Registers the session transcript a finished turn is about to write, so a `memory_search` started
 * once the turn has ended waits for it (getloopscale/loopzero#109). See
 * `memory/storage/pending-session-transcripts.ts`.
 *
 * Internal module, not part of the public API.
 */

import type { MemorySettings } from "../../types/agent.js";
import type { Run } from "../../types/run.js";
import { type MemoryRoot, resolveMemoryRoot } from "../memory/storage/memory-root.js";
import { trackSessionTranscript } from "../memory/storage/pending-session-transcripts.js";
import { sessionTranscriptAllowed } from "../runtime/lifecycle/post-run-lifecycle.js";

/** Register the transcript `run` may write; the returned function settles it. */
export function trackTurnTranscript(
  run: Run,
  workspaceCwd: string,
  memory: MemorySettings | undefined,
): () => void {
  if (!sessionTranscriptAllowed(memory)) return () => undefined;
  let memoryRoot: MemoryRoot;
  try {
    memoryRoot = resolveMemoryRoot(workspaceCwd, memory);
  } catch {
    // A memory root the resolver refuses (#474) gets no transcript, and the post-run lifecycle
    // reports the refusal on its write path; there is nothing here for a search to wait on.
    return () => undefined;
  }
  return trackSessionTranscript(memoryRoot, run.wait());
}
