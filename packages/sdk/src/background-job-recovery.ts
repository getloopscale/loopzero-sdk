/**
 * Finds the background jobs a stopped process left behind and settles each agent that has one
 * (getloopscale/loopzero-sdk#215).
 *
 * @packageDocumentation
 */

import { LoopZeroAgentError } from "./errors.js";
import { DEFAULT_STALE_MS } from "./internal/background/background-jobs.js";
import type {
  BackgroundJobRecord,
  BackgroundJobSettlement,
  BackgroundJobStore,
} from "./types/background-jobs.js";
import type { SDKAgent } from "./types/sdk-agent.js";

/** @public */
export interface RecoverBackgroundJobsOptions {
  /** The store the agents run their jobs with (`AgentOptions.backgroundJobs.store`). */
  readonly store: BackgroundJobStore;
  /** The agents' `backgroundJobs.staleMs`. Default 60,000. */
  readonly staleMs?: number;
  /**
   * Opens the agent of `agentId` as the process that ran it did: the same tools, the same
   * `backgroundJobs` store and the same session store (`Agent.resume(agentId, options)`). The
   * recovery does not dispose it.
   */
  readonly open: (agentId: string) => Promise<SDKAgent> | SDKAgent;
}

/** What became of one agent {@link recoverBackgroundJobs} found. @public */
export interface RecoveredBackgroundJobs {
  readonly agentId: string;
  /** `taken` when another process holds the session (`session_busy`) and settles it itself. */
  readonly outcome: "settled" | "taken" | "failed";
  readonly settlement?: BackgroundJobSettlement;
  readonly error?: { readonly message: string; readonly code?: string };
}

/** True when the record waits on a settle: its process died, or its notification was never sent. */
export function waitsOnSettle(record: BackgroundJobRecord, staleMs: number, now: number): boolean {
  if (record.state === "running") return now - record.heartbeatAt > staleMs;
  return record.deliveredAt === undefined;
}

/**
 * The agents whose jobs wait on a settle, oldest job first. A loopzero server uses it to find the
 * sessions its recovery worker settles through the agent's own route.
 *
 * @public
 */
export async function agentsWithBackgroundJobsToSettle(
  store: BackgroundJobStore,
  staleMs: number = DEFAULT_STALE_MS,
): Promise<string[]> {
  const now = Date.now();
  const ids: string[] = [];
  for (const record of await store.listAll()) {
    if (waitsOnSettle(record, staleMs, now) && !ids.includes(record.agentId)) {
      ids.push(record.agentId);
    }
  }
  return ids;
}

function errorOf(err: unknown): { message: string; code?: string } {
  const message = err instanceof Error ? err.message : String(err);
  const code = err instanceof LoopZeroAgentError ? err.code : undefined;
  return code !== undefined ? { message, code } : { message };
}

/**
 * Settle every agent with a job that waits on it: a job still `running` whose heartbeat went stale
 * (its process died) is recorded as failed with `background_job_interrupted`, and every ended job
 * whose notification turn was never written gets it, once. Call it at startup and then on a timer,
 * in a process that shares the job store and the session store with the ones that run the agents.
 * Two processes recovering together deliver each job once: the session's single writer refuses the
 * second (`session_busy`), and a notification already in the transcript is never sent again.
 *
 * @returns One entry per agent this call opened, in the order the store listed their jobs.
 * @public
 */
export async function recoverBackgroundJobs(
  options: RecoverBackgroundJobsOptions,
): Promise<RecoveredBackgroundJobs[]> {
  const recovered: RecoveredBackgroundJobs[] = [];
  for (const agentId of await agentsWithBackgroundJobsToSettle(options.store, options.staleMs)) {
    try {
      const agent = await options.open(agentId);
      const settlement = await agent.settleBackgroundJobs();
      recovered.push({ agentId, outcome: "settled", settlement });
    } catch (err) {
      const taken = err instanceof LoopZeroAgentError && err.code === "session_busy";
      recovered.push(
        taken ? { agentId, outcome: "taken" } : { agentId, outcome: "failed", error: errorOf(err) },
      );
    }
  }
  return recovered;
}
