/**
 * The lease a local agent holds while one turn runs, renewed in the background and released when the
 * turn's post-run work is done.
 *
 * Internal module, not part of the public API.
 */

import { ConfigurationError } from "../../errors.js";
import type { AgentRunLeases } from "../../types/agent-run-leases.js";
import { diag } from "../diagnostics.js";

/** How long a lease lasts without renewal when the agent does not set `runLeaseMs`. */
export const DEFAULT_RUN_LEASE_MS = 30_000;

export interface HeldRunLease {
  readonly runId: string;
  /** Give the turn up. Safe to call twice. Does nothing once the lease was abandoned. */
  release(): Promise<void>;
  /**
   * Stop renewing and never release: the lease ends by itself and the turn reads as interrupted,
   * for another process to recover. Used when a shutdown cannot wait for the turn.
   */
  abandon(): void;
}

/**
 * Hold `agentId`'s turn as a new run. With `takeOver`, only a lease that ended without being
 * released is taken: the turn is being recovered. Throws `ConfigurationError`
 * (`agent_run_in_progress`) when another run holds it, or (`agent_run_not_interrupted`) when
 * `takeOver` finds no ended lease, so a second recoverer never runs the same turn again.
 */
export async function holdRunLease(
  leases: AgentRunLeases,
  agentId: string,
  options: { leaseMs: number; takeOver: boolean },
): Promise<HeldRunLease> {
  const runId = globalThis.crypto.randomUUID();
  const { leaseMs } = options;
  if (options.takeOver) {
    if (!(await leases.takeOver(agentId, runId, leaseMs))) {
      throw new ConfigurationError(
        `agent "${agentId}" has no interrupted turn to recover: its lease is free, held or already taken over.`,
        { code: "agent_run_not_interrupted" },
      );
    }
  } else if (!(await leases.claim(agentId, runId, leaseMs))) {
    throw new ConfigurationError(
      `agent "${agentId}" is running a turn in another process; its lease has not ended.`,
      { code: "agent_run_in_progress" },
    );
  }
  let released = false;
  const renew = async (): Promise<void> => {
    if (released) return;
    try {
      if (!(await leases.renew(agentId, runId, leaseMs))) {
        diag(`[loopzero-sdk] agent "${agentId}" lost the lease of run ${runId}\n`);
        clearInterval(timer);
      }
    } catch (err) {
      // The store did not answer; the next tick asks again, and the lease holds until it ends.
      diag(
        `[loopzero-sdk] renewing the lease of agent "${agentId}" failed: ${err instanceof Error ? err.message : String(err)}\n`,
      );
    }
  };
  const timer = setInterval(() => void renew(), Math.max(1, Math.floor(leaseMs / 3)));
  timer.unref();
  return {
    runId,
    release: async () => {
      if (released) return;
      released = true;
      clearInterval(timer);
      await leases.release(agentId, runId);
    },
    abandon: () => {
      released = true;
      clearInterval(timer);
    },
  };
}
