/**
 * Session transcripts on their way to disk, per memory root, so a `memory_search` started in the
 * same process sees the turn that finished last (getloopscale/loopzero#109).
 *
 * The transcript of a finished turn is written by the post-run lifecycle, after `send()` resolved,
 * and the index learned about it only at its next sync. A search made by another agent right after
 * the turn could therefore run before the file existed, or after it existed and before anything
 * indexed it. `LocalAgent` registers the write here before it resolves the turn, and the search
 * waits for the writes of its root, then syncs the index when a transcript landed since its last
 * sync.
 *
 * Process-wide (`globalSingleton`), because the agent writing and the agent searching are separate
 * instances, and possibly separate copies of this bundle.
 *
 * Internal module, not part of the public API.
 */

import { diag } from "../../diagnostics.js";
import { globalSingleton } from "../../global-singleton.js";
import type { MemoryRoot } from "./memory-root.js";

interface PendingTranscript {
  readonly write: Promise<void>;
  /** False while the turn is still running: a search does not wait for a turn, only for its write. */
  ready: boolean;
}

interface RootTranscripts {
  /** Writes registered and not finished yet. */
  readonly pending: Set<PendingTranscript>;
  /** Bumped by every transcript written under the root. */
  written: number;
}

/**
 * How long a search waits for pending transcripts before it searches without them. A write that
 * takes this long is stuck (a post-run hook that never returns), and a search must not hang on it.
 */
const PENDING_WAIT_LIMIT_MS = 10_000;

function transcriptsOf(memoryRoot: MemoryRoot): RootTranscripts {
  const roots = globalSingleton(
    "loopzero-sdk.memory.pending-session-transcripts",
    () => new Map<string, RootTranscripts>(),
  );
  let entry = roots.get(memoryRoot);
  if (entry === undefined) {
    entry = { pending: new Set(), written: 0 };
    roots.set(memoryRoot, entry);
  }
  return entry;
}

/**
 * Register a transcript about to be written under `memoryRoot`. Call the returned function once the
 * write is done or skipped; calling it again does nothing.
 *
 * `turnEnded`, when given, is the turn's result: a search waits for this write only once it has
 * settled, so a search made while another agent's turn is still running is not held for that turn.
 */
export function trackSessionTranscript(
  memoryRoot: MemoryRoot,
  turnEnded?: Promise<unknown>,
): () => void {
  const entry = transcriptsOf(memoryRoot);
  let settle: () => void = () => undefined;
  const pending: PendingTranscript = {
    write: new Promise<void>((resolve) => {
      settle = resolve;
    }),
    ready: turnEnded === undefined,
  };
  if (turnEnded !== undefined) {
    const markReady = (): void => {
      pending.ready = true;
    };
    turnEnded.then(markReady, markReady);
  }
  entry.pending.add(pending);
  return () => {
    if (!entry.pending.delete(pending)) return;
    settle();
  };
}

/** Record that a transcript landed under `memoryRoot`; called by the writer after the file is in place. */
export function markSessionTranscriptWritten(memoryRoot: MemoryRoot): void {
  transcriptsOf(memoryRoot).written += 1;
}

/** The count {@link markSessionTranscriptWritten} has reached for `memoryRoot`. */
export function sessionTranscriptsWritten(memoryRoot: MemoryRoot): number {
  return transcriptsOf(memoryRoot).written;
}

/** The writes of turns that already ended, which a search waits for. */
function readyWrites(entry: RootTranscripts): Promise<void>[] {
  return [...entry.pending].filter((pending) => pending.ready).map((pending) => pending.write);
}

/**
 * Wait until no transcript of an ended turn is pending under `memoryRoot`, at most
 * {@link PENDING_WAIT_LIMIT_MS}, and return {@link sessionTranscriptsWritten}. A turn that ends
 * while waiting is waited for too.
 */
export async function settledSessionTranscripts(memoryRoot: MemoryRoot): Promise<number> {
  const entry = transcriptsOf(memoryRoot);
  const deadline = Date.now() + PENDING_WAIT_LIMIT_MS;
  for (let writes = readyWrites(entry); writes.length > 0; writes = readyWrites(entry)) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      diag(
        `[loopzero-sdk] memory_search waited ${PENDING_WAIT_LIMIT_MS} ms for ${writes.length} session transcript(s) under ${memoryRoot} and searched without them\n`,
      );
      break;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(writes),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, remaining);
      }),
    ]);
    clearTimeout(timer);
  }
  return entry.written;
}
