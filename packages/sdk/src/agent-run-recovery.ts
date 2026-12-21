/**
 * Finds the turns of local agents whose process died and continues each one from its last step.
 *
 * @packageDocumentation
 */

import { LoopZeroAgentError } from "./errors.js";
import { durableTurnSettled } from "./internal/agent-run/running-turns.js";
import type {
  AgentRunLeaseRecord,
  AgentRunLeases,
  RecoveredAgentRun,
} from "./types/agent-run-leases.js";
import type { SDKAgent } from "./types/sdk-agent.js";

export {
  createFileAgentRunLeases,
  createInMemoryAgentRunLeases,
} from "./internal/agent-run/run-lease-stores.js";
export {
  type AgentRunsDrained,
  drainAgentRuns,
} from "./internal/agent-run/running-turns.js";

/** @public */
export interface RecoverAgentRunsOptions {
  /** The lease store the agents run with (`AgentOptions.runLeases`). */
  readonly leases: AgentRunLeases;
  /**
   * Opens the agent of an interrupted turn, as the process that ran it did: the same tools, the
   * same `runLeases` and the same session store (`Agent.resume(lease.agentId, options)`).
   */
  readonly open: (lease: AgentRunLeaseRecord) => Promise<SDKAgent> | SDKAgent;
}

function errorOf(err: unknown): { message: string; code?: string } {
  const message = err instanceof Error ? err.message : String(err);
  const code = err instanceof LoopZeroAgentError ? err.code : undefined;
  return code !== undefined ? { message, code } : { message };
}

/**
 * A recovery that found nothing to do: another process took the turn over first, or still writes
 * its session (`session_busy` from opening the agent), so the turn is not this process's to continue.
 */
function takenElsewhere(err: unknown): boolean {
  return (
    err instanceof LoopZeroAgentError &&
    (err.code === "agent_run_not_interrupted" || err.code === "session_busy")
  );
}

async function recoverOne(
  lease: AgentRunLeaseRecord,
  open: RecoverAgentRunsOptions["open"],
): Promise<RecoveredAgentRun | undefined> {
  const base = { agentId: lease.agentId, runId: lease.runId };
  try {
    const agent = await open(lease);
    const result = await (await agent.send("", { recoverInterruptedTurn: true })).wait();
    await durableTurnSettled(lease.agentId);
    return {
      ...base,
      status: result.status,
      ...(result.error !== undefined
        ? {
            error: {
              message: result.error.message,
              ...(result.error.code !== undefined ? { code: String(result.error.code) } : {}),
            },
          }
        : {}),
    };
  } catch (err) {
    if (takenElsewhere(err)) return undefined;
    if (err instanceof LoopZeroAgentError && err.code === "agent_run_deferred") {
      return { ...base, status: "deferred" };
    }
    return { ...base, status: "failed", error: errorOf(err) };
  }
}

/**
 * Continue every turn whose lease ended without being released: its process died mid-turn. Each one
 * is taken over (exactly one of several recovering processes gets it) and continued from the last
 * step its checkpoints wrote. A tool that was running when the process died runs again only when it
 * declares `idempotent: true`; any other gets the error result "interrupted by a restart", and the
 * model decides what to do. Call it at startup and then on a timer, in a process that shares the
 * lease store and the session store with the ones that run the agents. A turn that had already ended
 * on deferred calls is reported as `deferred` and left for their decisions.
 *
 * @returns One entry per turn this call took over, in the order the store listed them.
 * @public
 */
export async function recoverAgentRuns(
  options: RecoverAgentRunsOptions,
): Promise<RecoveredAgentRun[]> {
  const recovered: RecoveredAgentRun[] = [];
  for (const lease of await options.leases.expired()) {
    const outcome = await recoverOne(lease, options.open);
    if (outcome !== undefined) recovered.push(outcome);
  }
  return recovered;
}
