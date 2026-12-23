/**
 * Background jobs (getloopscale/loopzero-sdk#215): the record of a tool call or subagent call marked
 * `background`, and the store that keeps it. Contract types only; the implementation lives in
 * `internal/background/`.
 *
 * @packageDocumentation
 */

/** Where a background job stands. `running` until it ends one of the three other ways. @public */
export type BackgroundJobState = "running" | "finished" | "error" | "cancelled";

/**
 * One background job, as its store keeps it.
 *
 * @public
 */
export interface BackgroundJobRecord {
  /** `job-` plus random hex. The model reads and cancels the job by it. */
  readonly jobId: string;
  /** The agent (session) that started the job, and that its notification turn goes to. */
  readonly agentId: string;
  /** The tool call that started the job. */
  readonly toolUseId: string;
  /** The tool or subagent the job runs. */
  readonly toolName: string;
  readonly state: BackgroundJobState;
  /** The process that runs the job. Another process reads a stale heartbeat as its death. */
  readonly owner: string;
  readonly startedAt: number;
  /** Renewed while the job runs; see `BackgroundJobsOptions.staleMs`. */
  readonly heartbeatAt: number;
  readonly endedAt?: number;
  /** The tool's text result, for a `finished` job. */
  readonly result?: string;
  /** Why the job ended `error` or `cancelled`. */
  readonly error?: { readonly code: string; readonly message: string };
  /** When the job's notification turn was written. Absent until then. */
  readonly deliveredAt?: number;
}

/**
 * Keeps background job records. `put` replaces the record with the same `agentId` and `jobId`.
 * `createFileBackgroundJobStore` and `createInMemoryBackgroundJobStore` implement it; a store shared
 * by several processes (a database) lets any of them settle the jobs a dead one left.
 *
 * @public
 */
export interface BackgroundJobStore {
  put(record: BackgroundJobRecord): Promise<void>;
  get(agentId: string, jobId: string): Promise<BackgroundJobRecord | undefined>;
  /** Every record of one agent, oldest first. */
  list(agentId: string): Promise<BackgroundJobRecord[]>;
  /** Every record of every agent, for `recoverBackgroundJobs`. */
  listAll(): Promise<BackgroundJobRecord[]>;
}

/**
 * `AgentOptions.backgroundJobs`.
 *
 * @public
 */
export interface BackgroundJobsOptions {
  /**
   * Where job records are kept. Default: one JSON file per job under `background-jobs/` in the
   * project's state directory (`~/.loopzero/projects/<cwd>/background-jobs`, or
   * `$LOOPZERO_STATE_DIR/background-jobs`).
   */
  store?: BackgroundJobStore;
  /** How often a running job renews its heartbeat, in ms. Default 10,000. */
  heartbeatMs?: number;
  /**
   * How old a running job's heartbeat may get before another process treats its owner as dead
   * and settles the job as failed (`background_job_interrupted`), in ms. Default 60,000. Must be
   * larger than `heartbeatMs`.
   */
  staleMs?: number;
}

/**
 * What one `settleBackgroundJobs` call did.
 *
 * @public
 */
export interface BackgroundJobSettlement {
  /** Jobs whose process had died, now recorded as `error` with `background_job_interrupted`. */
  readonly interrupted: readonly string[];
  /** Jobs whose notification turn this call wrote. */
  readonly delivered: readonly string[];
}
