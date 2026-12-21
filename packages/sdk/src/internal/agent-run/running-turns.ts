/**
 * The durable turns this process is running, and the drain a process runs as it shuts down.
 *
 * Internal module; `drainAgentRuns` and `AgentRunsDrained` are public through the package index.
 */

import type { HeldRunLease } from "./held-run-lease.js";

/** The durable turn each agent of this process is running, settled once its writes are done. */
const running = new Map<
  string,
  { readonly settled: Promise<void>; readonly lease: HeldRunLease }
>();

/** Set by {@link drainAgentRuns}: new durable turns are refused while the process shuts down. */
let draining = false;

/** Whether {@link drainAgentRuns} was called in this process. */
export function isDrainingAgentRuns(): boolean {
  return draining;
}

/**
 * Note that `agentId`'s durable turn runs until `done` settles: written and its lease released.
 * `recoverAgentRuns` waits on it, so a recovered turn is on disk when the recovery returns.
 */
export function trackDurableTurn(agentId: string, lease: HeldRunLease, done: Promise<void>): void {
  const entry = {
    lease,
    settled: done.finally(() => {
      if (running.get(agentId) === entry) running.delete(agentId);
    }),
  };
  running.set(agentId, entry);
}

/** Resolves once the durable turn `agentId` is running in this process has been written. */
export function durableTurnSettled(agentId: string): Promise<void> {
  return running.get(agentId)?.settled ?? Promise.resolve();
}

/** What {@link drainAgentRuns} did with the durable turns that were running. @public */
export interface AgentRunsDrained {
  /** Turns that ended, were written and released their lease within the deadline. */
  readonly finished: number;
  /**
   * Turns still running at the deadline. Their leases were left to end unreleased, so
   * `recoverAgentRuns` in another process continues them from their last step.
   */
  readonly abandoned: number;
}

/**
 * For a process that is shutting down: refuse new durable turns (`agent_runs_draining`), wait up to
 * `timeoutMs` for the ones running to end, and leave the leases of those still running to end
 * unreleased, so another process recovers them. Call it before the agents are disposed: disposing
 * aborts a turn, and an aborted turn that released its lease is not recovered.
 *
 * @public
 */
export async function drainAgentRuns(options: { timeoutMs: number }): Promise<AgentRunsDrained> {
  draining = true;
  const turns = [...running.values()];
  let settledCount = 0;
  const all = Promise.all(
    turns.map((t) =>
      t.settled.then(() => {
        settledCount++;
      }),
    ),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = await Promise.race([
    all.then(() => false),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), options.timeoutMs);
      timer.unref();
    }),
  ]);
  clearTimeout(timer);
  if (!timedOut) return { finished: turns.length, abandoned: 0 };
  for (const t of running.values()) t.lease.abandon();
  return { finished: settledCount, abandoned: turns.length - settledCount };
}
