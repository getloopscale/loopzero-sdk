/**
 * D213 — single-flight guard for `Eval.run`. Module-level `Set<string>`
 * tracks running names; `acquire` throws on collision; `release` is
 * idempotent.
 *
 * Internal module, not part of the public API.
 */

import { LoopZeroAgentError } from "../../errors.js";

const RUNNING = new Set<string>();

/**
 * Thrown when an eval starts under a name another run in this process is still using. Code
 * `eval_already_running`, not retryable: pick a unique name per concurrent run.
 */
export class EvalAlreadyRunningError extends LoopZeroAgentError {
  override readonly name = "EvalAlreadyRunningError";
  readonly evalName: string;
  constructor(evalName: string) {
    // Not retryable by the caller: the name collides until the other run finishes or the caller
    // picks a different one, and a retry loop would spin against a live run.
    super(
      `Eval "${evalName}" is already running in this process. Use a unique name per concurrent run (D213).`,
      { code: "eval_already_running", isRetryable: false },
    );
    this.evalName = evalName;
  }
}

export function acquireSingleFlight(name: string): void {
  if (RUNNING.has(name)) {
    throw new EvalAlreadyRunningError(name);
  }
  RUNNING.add(name);
}

export function releaseSingleFlight(name: string): void {
  RUNNING.delete(name);
}

/** Test-only — clears the running set. NOT exported via barrel. */
export function __resetSingleFlightForTests(): void {
  RUNNING.clear();
}
