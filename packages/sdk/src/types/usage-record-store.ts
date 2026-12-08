/**
 * Owner: `internal/runtime/lifecycle/` (1 of 1 importers). Derived from the import graph, not
 * declared — `tests/lint/types-name-their-owner.test.ts` re-derives it.
 *
 * The pluggable usage-record seam: where an agent writes what each run consumed.
 *
 * `RunResult.usage` and `RunResult.cost` describe one run to whoever awaited it, and are gone when
 * that caller is. A host that bills, rate-limits or reports per agent needs them to outlive the
 * process, in a store several hosts can share. This port is that store, injected the same way as
 * `local.sessionStore`: pass an implementation as `local.usageStore` and the agent appends one
 * {@link RunUsageRecord} after every run that reported usage.
 *
 * The port is write-only on purpose. The agent only ever appends; reading and aggregating are the
 * store's own API, because what a host asks of its usage (per agent, per day, per model) differs
 * per host and per engine.
 *
 * @public
 */

import type { CostBreakdown, TokenUsage } from "./usage.js";

/**
 * What one run consumed, as the agent appends it to a {@link UsageRecordStore}.
 *
 * @public
 */
export interface RunUsageRecord {
  /** The run's id (`RunResult.id`). Unique per run, so a store can make a retried append idempotent. */
  readonly runId: string;
  /** The agent that ran it. */
  readonly agentId: string;
  /** The model id the agent was configured with, such as `"openai/gpt-4o-mini"`. */
  readonly model: string;
  /** How the run ended. A failed or cancelled run that reported usage is recorded too: it was billed. */
  readonly status: "finished" | "error" | "cancelled" | "deferred";
  /** When the record was made, as an ISO 8601 timestamp. */
  readonly recordedAt: string;
  /** Tokens summed across the run's rounds, with the per-request breakdown when the provider gave one. */
  readonly usage: TokenUsage;
  /** The run's cost when the SDK could price it; absent otherwise. */
  readonly cost?: CostBreakdown;
}

/**
 * The pluggable usage-record store. One method the agent calls, one it may call on shutdown.
 *
 * @public
 */
export interface UsageRecordStore {
  /**
   * Persist `record`. Called once per run that reported usage, after the run resolved and inside
   * the agent's send mutex, so records of one agent arrive in run order.
   *
   * Best-effort at the call site, like a session append: a rejection is reported on the SDK's
   * diagnostics channel and never reaches the caller of `send`, whose run already resolved. A store
   * that must not lose a record should retry internally. Appending the same `runId` twice SHOULD
   * keep one record, so such a retry is safe.
   */
  appendUsage(record: RunUsageRecord): Promise<void>;
  /**
   * Release store-level resources. OPTIONAL, and never called by the agent: one store is usually
   * shared by many agents, so its lifetime belongs to whoever created it.
   */
  dispose?(): Promise<void>;
}
