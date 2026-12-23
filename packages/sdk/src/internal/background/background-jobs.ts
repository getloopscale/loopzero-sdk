/**
 * The background jobs of one local agent (getloopscale/loopzero-sdk#215).
 *
 * A tool or subagent marked `background` hands its work to {@link BackgroundJobs.start}, which
 * records the job, runs the work on its own `AbortSignal` and returns the job id at once. While the
 * work runs its record's heartbeat is renewed. When it ends, the record gets its outcome and the
 * agent is sent a follow-up turn carrying it (`origin: { kind: "task-notification", taskId }`);
 * the record is marked delivered once that turn is written. Deliveries run one at a time, in the
 * order the jobs ended.
 *
 * {@link BackgroundJobs.settle} picks up what a dead process left: a `running` record with a stale
 * heartbeat becomes `error` (`background_job_interrupted`), and every ended record not yet
 * delivered is delivered. A job whose notification is already in the session transcript is only
 * marked, never sent again.
 *
 * Internal module, not part of the public API.
 */

import { randomBytes, randomUUID } from "node:crypto";
import { hostname } from "node:os";

import { ConfigurationError } from "../../errors.js";
import type {
  BackgroundJobRecord,
  BackgroundJobSettlement,
  BackgroundJobStore,
} from "../../types/background-jobs.js";
import type { ToolResultContentBlock } from "../../types/content-blocks.js";
import { diagFailure } from "../diagnostics.js";

/** Identifies this process in the records it owns. */
const PROCESS_OWNER = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;

export const DEFAULT_HEARTBEAT_MS = 10_000;
export const DEFAULT_STALE_MS = 60_000;
/** The longest result a notification carries; the model reads the rest with `background_job_result`. */
const NOTIFICATION_RESULT_CHARS = 20_000;

/** What the jobs need from the agent that owns them. */
export interface BackgroundJobHost {
  readonly agentId: string;
  readonly store: BackgroundJobStore;
  readonly heartbeatMs: number;
  readonly staleMs: number;
  /** Send `text` to the agent as a follow-up turn stamped with `jobId`, and wait for it to end. */
  deliver(text: string, jobId: string): Promise<void>;
  /** The job ids whose notification turn the session transcript already holds. */
  notifiedJobIds(): Promise<ReadonlySet<string>>;
}

export type BackgroundWork = (signal: AbortSignal) => Promise<string | ToolResultContentBlock[]>;

interface RunningJob {
  readonly controller: AbortController;
  readonly done: Promise<void>;
  cancelReason?: string;
}

function aborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

function textOf(result: string | ToolResultContentBlock[]): string {
  if (typeof result === "string") return result;
  return result
    .map((block) => (block.type === "text" ? block.text : `[${block.type} block]`))
    .join("\n");
}

function errorOf(err: unknown): { code: string; message: string } {
  const message = err instanceof Error ? err.message : String(err);
  const code = (err as { code?: unknown })?.code;
  return { code: typeof code === "string" ? code : "background_job_failed", message };
}

/** The first line names the job and its outcome; surfaces and tests find a notification by it. */
export function notificationText(record: BackgroundJobRecord): string {
  const call = `The background call to ${record.toolName} (call ${record.toolUseId})`;
  const head = `[background job ${record.jobId} ${record.state}]`;
  if (record.state === "finished") {
    const result = record.result ?? "";
    const shown =
      result.length > NOTIFICATION_RESULT_CHARS
        ? `${result.slice(0, NOTIFICATION_RESULT_CHARS)}\n[... ${result.length - NOTIFICATION_RESULT_CHARS} more characters: read them with background_job_result]`
        : result;
    return `${head}\n${call} finished. Its result:\n${shown}`;
  }
  const error = record.error ?? { code: "background_job_failed", message: "no reason recorded" };
  if (record.state === "cancelled") return `${head}\n${call} was cancelled: ${error.message}`;
  return `${head}\n${call} failed with ${error.code}: ${error.message}`;
}

function interruptedRecord(record: BackgroundJobRecord, now: number): BackgroundJobRecord {
  return {
    ...record,
    state: "error",
    error: {
      code: "background_job_interrupted",
      message: `the process that ran it (${record.owner}) stopped before it ended; its last heartbeat was ${new Date(record.heartbeatAt).toISOString()}`,
    },
    endedAt: now,
  };
}

export class BackgroundJobs {
  readonly #host: BackgroundJobHost;
  readonly #running = new Map<string, RunningJob>();
  /** One write chain per job, so a heartbeat never lands after the outcome. */
  readonly #writes = new Map<string, Promise<void>>();
  readonly #queued = new Set<string>();
  #deliveries: Promise<void> = Promise.resolve();
  #settling: Promise<BackgroundJobSettlement> | undefined;
  #delivering = 0;
  #disposed = false;

  constructor(host: BackgroundJobHost) {
    if (host.staleMs <= host.heartbeatMs) {
      throw new ConfigurationError(
        `backgroundJobs.staleMs (${host.staleMs}) must be larger than heartbeatMs (${host.heartbeatMs})`,
        { code: "invalid_background_jobs" },
      );
    }
    this.#host = host;
  }

  #write(record: BackgroundJobRecord): Promise<void> {
    const previous = this.#writes.get(record.jobId) ?? Promise.resolve();
    const next = previous.then(() => this.#host.store.put(record));
    const settled = next.catch(() => undefined);
    this.#writes.set(record.jobId, settled);
    void settled.then(() => {
      if (this.#writes.get(record.jobId) === settled) this.#writes.delete(record.jobId);
    });
    return next;
  }

  /** Record the job, start the work and return the job id. */
  async start(toolName: string, toolUseId: string, work: BackgroundWork): Promise<string> {
    if (this.#disposed) {
      throw new ConfigurationError(`agent "${this.#host.agentId}" is disposed`, {
        code: "agent_disposed",
      });
    }
    const jobId = `job-${randomBytes(8).toString("hex")}`;
    const now = Date.now();
    let record: BackgroundJobRecord = {
      jobId,
      agentId: this.#host.agentId,
      toolUseId,
      toolName,
      state: "running",
      owner: PROCESS_OWNER,
      startedAt: now,
      heartbeatAt: now,
    };
    await this.#write(record);
    const controller = new AbortController();
    const heartbeat = setInterval(() => {
      record = { ...record, heartbeatAt: Date.now() };
      this.#write(record).catch((err: unknown) => {
        diagFailure(
          `[loopzero-sdk] background job ${jobId}: heartbeat write failed: ${String(err)}\n`,
        );
      });
    }, this.#host.heartbeatMs);
    heartbeat.unref();
    const job: RunningJob = {
      controller,
      done: Promise.resolve()
        // The abort settles the job even when the handler ignores its signal, so a cancel or a
        // dispose never waits on work that will not stop.
        .then(() => Promise.race([work(controller.signal), aborted(controller.signal)]))
        .then(
          (result): BackgroundJobRecord =>
            job.cancelReason !== undefined
              ? this.#cancelled(record, job.cancelReason)
              : { ...record, state: "finished", result: textOf(result), endedAt: Date.now() },
          (err: unknown): BackgroundJobRecord =>
            job.cancelReason !== undefined
              ? this.#cancelled(record, job.cancelReason)
              : { ...record, state: "error", error: errorOf(err), endedAt: Date.now() },
        )
        .then(async (ended) => {
          clearInterval(heartbeat);
          record = ended;
          await this.#write(ended);
          this.#running.delete(jobId);
          if (!this.#disposed) this.#enqueue(ended);
        })
        .catch((err: unknown) => {
          clearInterval(heartbeat);
          this.#running.delete(jobId);
          diagFailure(
            `[loopzero-sdk] background job ${jobId}: recording its outcome failed: ${String(err)}\n`,
          );
        }),
    };
    this.#running.set(jobId, job);
    return jobId;
  }

  #cancelled(record: BackgroundJobRecord, reason: string): BackgroundJobRecord {
    return {
      ...record,
      state: "cancelled",
      error: { code: "background_job_cancelled", message: reason },
      endedAt: Date.now(),
    };
  }

  list(): Promise<BackgroundJobRecord[]> {
    return this.#host.store.list(this.#host.agentId);
  }

  get(jobId: string): Promise<BackgroundJobRecord | undefined> {
    return this.#host.store.get(this.#host.agentId, jobId);
  }

  /** Abort a job this process runs. Returns what happened, in words the model reads. */
  async cancel(jobId: string, reason: string): Promise<string> {
    const job = this.#running.get(jobId);
    if (job === undefined) {
      const record = await this.get(jobId);
      if (record === undefined) return `No background job ${jobId}.`;
      if (record.state !== "running")
        return `Background job ${jobId} already ended: ${record.state}.`;
      return `Background job ${jobId} runs in another process (${record.owner}); it cannot be cancelled from here.`;
    }
    job.cancelReason = reason;
    job.controller.abort(new Error(reason));
    await job.done;
    return `Cancelled background job ${jobId}.`;
  }

  #enqueue(record: BackgroundJobRecord, delivered?: string[]): Promise<void> {
    if (this.#queued.has(record.jobId)) return this.#deliveries;
    this.#queued.add(record.jobId);
    this.#delivering += 1;
    this.#deliveries = this.#deliveries
      .then(() => this.#deliverOne(record.jobId, delivered))
      .finally(() => {
        this.#queued.delete(record.jobId);
        this.#delivering -= 1;
      });
    return this.#deliveries;
  }

  async #deliverOne(jobId: string, delivered: string[] | undefined): Promise<void> {
    try {
      const record = await this.get(jobId);
      if (record === undefined || record.state === "running" || record.deliveredAt !== undefined) {
        return;
      }
      if (!(await this.#host.notifiedJobIds()).has(jobId)) {
        await this.#host.deliver(notificationText(record), jobId);
        delivered?.push(jobId);
      }
      await this.#write({ ...record, deliveredAt: Date.now() });
    } catch (err) {
      // Left undelivered on purpose: the next settle sends it, so the result is not lost.
      diagFailure(
        `[loopzero-sdk] background job ${jobId}: the notification turn failed and will be retried by the next settle: ${err instanceof Error ? err.message : String(err)}\n`,
      );
    }
  }

  /** Passes run one after another, so a job is delivered by exactly one of them. */
  settle(): Promise<BackgroundJobSettlement> {
    const previous = this.#settling ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(() => this.#settleOnce());
    this.#settling = next;
    return next;
  }

  async #settleOnce(): Promise<BackgroundJobSettlement> {
    const interrupted: string[] = [];
    const delivered: string[] = [];
    const now = Date.now();
    const pending: Promise<void>[] = [];
    for (const record of await this.list()) {
      if (record.state !== "running") {
        if (record.deliveredAt === undefined) pending.push(this.#enqueue(record, delivered));
        continue;
      }
      if (!this.#ownerIsDead(record, now)) continue;
      const ended = interruptedRecord(record, now);
      await this.#write(ended);
      interrupted.push(record.jobId);
      pending.push(this.#enqueue(ended, delivered));
    }
    await Promise.all(pending);
    return { interrupted, delivered };
  }

  /** A running record this process does not run, whose heartbeat is past the stale window. */
  #ownerIsDead(record: BackgroundJobRecord, now: number): boolean {
    return !this.#running.has(record.jobId) && now - record.heartbeatAt > this.#host.staleMs;
  }

  /** True when this agent has nothing running and nothing left to deliver. */
  get isIdle(): boolean {
    return this.#running.size === 0 && this.#delivering === 0;
  }

  /** Resolves once no job runs and no notification is pending, including jobs those turns start. */
  async idle(): Promise<void> {
    while (!this.isIdle) {
      await Promise.all([...[...this.#running.values()].map((job) => job.done), this.#deliveries]);
    }
  }

  /** Abort every running job; their records end `cancelled` and are delivered by a later settle. */
  async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    const running = [...this.#running.values()];
    for (const job of running) {
      job.cancelReason = "the agent was disposed while the job ran";
      job.controller.abort(new Error(job.cancelReason));
    }
    await Promise.all(running.map((job) => job.done));
  }
}
