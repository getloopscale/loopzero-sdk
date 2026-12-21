/**
 * Leases on the turns of local agents, so a turn whose process died can be found and finished by
 * another process. @public
 */

/**
 * Where the lease of each agent's running turn is kept. Every process that may run or recover the
 * same agents must share one: `createFileAgentRunLeases(dir)` on one machine, a database-backed one
 * (`PostgresAgentRunLeases` from `loopzero-storage-postgres`) across machines.
 *
 * An agent runs one turn at a time, so a lease is keyed by `agentId`. `runId` names the turn that
 * holds it. Times are wall-clock milliseconds (`Date.now()`), because the processes that share a
 * store share no other clock.
 *
 * @public
 */
export interface AgentRunLeases {
  /**
   * Hold the agent's turn for `leaseMs` as `runId`. `false` while another run's lease has not
   * ended. A lease that ended without being released (its process died) is taken over.
   */
  claim(agentId: string, runId: string, leaseMs: number): Promise<boolean>;
  /**
   * Take over a lease that ended without being released, as `runId`. `false` when the agent has no
   * such lease: it is free, held, or already taken over. Exactly one of two concurrent callers wins.
   */
  takeOver(agentId: string, runId: string, leaseMs: number): Promise<boolean>;
  /** Hold it for `leaseMs` more from now; `false` when `runId` no longer holds it. */
  renew(agentId: string, runId: string, leaseMs: number): Promise<boolean>;
  /** Give the turn up. Nothing happens when `runId` does not hold it. */
  release(agentId: string, runId: string): Promise<void>;
  /** The leases that ended without being released: turns whose process died. */
  expired(): Promise<ReadonlyArray<AgentRunLeaseRecord>>;
}

/** One lease an {@link AgentRunLeases} store keeps. @public */
export interface AgentRunLeaseRecord {
  readonly agentId: string;
  readonly runId: string;
  /** When the lease ends unless renewed, in wall-clock milliseconds. */
  readonly until: number;
}

/** The outcome of one turn {@link recoverAgentRuns} took over. @public */
export interface RecoveredAgentRun {
  readonly agentId: string;
  /** The run id of the lease that ended, the turn that was interrupted. */
  readonly runId: string;
  readonly status: "finished" | "error" | "cancelled" | "deferred" | "failed";
  /** Set when the recovered turn could not start or ended in error. */
  readonly error?: { readonly message: string; readonly code?: string };
}
