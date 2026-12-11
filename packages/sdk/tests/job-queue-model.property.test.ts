/**
 * Model-based property test for `JobQueue`.
 *
 * fast-check generates sequences of enqueue, resolve, reject and cancel commands and runs
 * them against a real queue. The jobs are driven by deferreds the test settles, so the
 * order of events comes from the generated sequence, never from timers, and every
 * failure shrinks to a short sequence and replays from its seed and path.
 *
 * The invariants are read from the real queue after each step. None of them restates
 * the queue's implementation:
 *
 * - no more than `maxConcurrency` jobs are in status `running`;
 * - the queue is work conserving: a `pending` job only exists while every slot is taken,
 *   which is what a leaked slot (the cancel deadlock of #58) breaks;
 * - jobs start in the order they were enqueued, and each job function starts at most once;
 * - a job cancelled while pending never starts;
 * - `completed`, `failed` and `cancelled` are final;
 * - `cancel` returns true exactly when the job was `pending` or `running`;
 * - a completed job holds the value its function resolved with, and a failed job the
 *   message it rejected or threw with.
 */

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { JobQueue } from "../src/job-queue.js";

type JobKind = "cooperative" | "stubborn" | "throws";
type ObservedStatus = "pending" | "running" | "completed" | "failed" | "cancelled";

const FINAL_STATUSES: ReadonlySet<ObservedStatus> = new Set(["completed", "failed", "cancelled"]);

interface TrackedJob {
  readonly id: string;
  readonly kind: JobKind;
  startCount: number;
  signal: AbortSignal | undefined;
  settle:
    | ((outcome: { ok: true; value: number } | { ok: false; message: string }) => void)
    | undefined;
  settled: boolean;
  expectedResult: number | undefined;
  expectedError: string | undefined;
  cancelledWhilePending: boolean;
  lastStatus: ObservedStatus;
}

class QueueUnderTest {
  readonly queue: JobQueue;
  readonly jobs: TrackedJob[] = [];
  readonly startOrder: string[] = [];

  constructor(readonly maxConcurrency: number) {
    this.queue = new JobQueue({ maxConcurrency });
  }

  statusOf(job: TrackedJob): ObservedStatus {
    const status = this.queue.getJob(job.id)?.status;
    if (status === undefined) throw new Error(`job ${job.id} disappeared from the queue`);
    return status;
  }

  /** Jobs whose function started and has not been settled by the test yet. */
  settleable(): TrackedJob[] {
    return this.jobs.filter(
      (job) => job.startCount > 0 && !job.settled && job.settle !== undefined,
    );
  }
}

/** Drain every pending microtask: the queue's promise chains carry no timers. */
const flush = async (): Promise<void> => {
  await new Promise<void>((resolve) => setImmediate(resolve));
  await new Promise<void>((resolve) => setImmediate(resolve));
};

function checkInvariants(sut: QueueUnderTest): void {
  const statuses = sut.jobs.map((job) => sut.statusOf(job));
  const running = statuses.filter((status) => status === "running").length;
  const pending = statuses.filter((status) => status === "pending").length;

  expect(running).toBeLessThanOrEqual(sut.maxConcurrency);
  if (pending > 0) expect(running).toBe(sut.maxConcurrency);

  const enqueueOrderOfStarted = sut.jobs.filter((job) => job.startCount > 0).map((job) => job.id);
  expect(sut.startOrder).toEqual(enqueueOrderOfStarted);

  sut.jobs.forEach((job, index) => {
    const status = statuses[index] as ObservedStatus;
    expect(job.startCount).toBeLessThanOrEqual(1);
    if (job.cancelledWhilePending) expect(job.startCount).toBe(0);
    if (FINAL_STATUSES.has(job.lastStatus)) expect(status).toBe(job.lastStatus);
    if (status === "completed") expect(sut.queue.getJob(job.id)?.result).toBe(job.expectedResult);
    if (status === "failed") expect(sut.queue.getJob(job.id)?.error).toBe(job.expectedError);
    job.lastStatus = status;
  });
}

class EnqueueCommand implements fc.AsyncCommand<object, QueueUnderTest> {
  constructor(readonly kind: JobKind) {}
  check = (): boolean => true;
  async run(_model: object, sut: QueueUnderTest): Promise<void> {
    const tracked: Partial<TrackedJob> = {
      startCount: 0,
      settled: false,
      cancelledWhilePending: false,
    };
    const id = sut.queue.enqueue((signal) => {
      const job = tracked as TrackedJob;
      job.startCount += 1;
      job.signal = signal;
      sut.startOrder.push(job.id);
      if (job.kind === "throws") {
        job.settled = true;
        job.expectedError = `sync throw from ${job.id}`;
        throw new Error(job.expectedError);
      }
      return new Promise<number>((resolve, reject) => {
        job.settle = (outcome) =>
          outcome.ok ? resolve(outcome.value) : reject(new Error(outcome.message));
        if (job.kind === "cooperative") {
          signal.addEventListener("abort", () => {
            job.settled = true;
            reject(new Error(`aborted ${job.id}`));
          });
        }
      });
    });
    Object.assign(tracked, { id, kind: this.kind, lastStatus: "pending" });
    sut.jobs.push(tracked as TrackedJob);
    await flush();
    checkInvariants(sut);
  }
  toString = (): string => `enqueue(${this.kind})`;
}

class SettleCommand implements fc.AsyncCommand<object, QueueUnderTest> {
  constructor(
    readonly pick: number,
    readonly outcome: "resolve" | "reject",
    readonly value: number,
  ) {}
  check = (): boolean => true;
  async run(_model: object, sut: QueueUnderTest): Promise<void> {
    const candidates = sut.settleable();
    const job = candidates[this.pick % Math.max(1, candidates.length)];
    if (job?.settle !== undefined) {
      job.settled = true;
      if (this.outcome === "resolve") {
        job.expectedResult = this.value;
        job.settle({ ok: true, value: this.value });
      } else {
        job.expectedError = `rejected ${job.id} with ${this.value}`;
        job.settle({ ok: false, message: job.expectedError });
      }
    }
    await flush();
    checkInvariants(sut);
  }
  toString = (): string => `${this.outcome}(#${this.pick}, ${this.value})`;
}

class CancelCommand implements fc.AsyncCommand<object, QueueUnderTest> {
  constructor(readonly pick: number) {}
  check = (): boolean => true;
  async run(_model: object, sut: QueueUnderTest): Promise<void> {
    if (sut.jobs.length === 0) {
      expect(sut.queue.cancel("no-such-job")).toBe(false);
      return;
    }
    const job = sut.jobs[this.pick % sut.jobs.length] as TrackedJob;
    const before = sut.statusOf(job);
    const cancelled = sut.queue.cancel(job.id);
    expect(cancelled).toBe(before === "pending" || before === "running");
    if (before === "pending") job.cancelledWhilePending = true;
    if (before === "running") expect(job.signal?.aborted).toBe(true);
    await flush();
    checkInvariants(sut);
  }
  toString = (): string => `cancel(#${this.pick})`;
}

const commandArbitraries = [
  fc
    .constantFrom<JobKind>("cooperative", "stubborn", "throws")
    .map((kind) => new EnqueueCommand(kind)),
  fc
    .tuple(fc.nat(7), fc.constantFrom<"resolve" | "reject">("resolve", "reject"), fc.integer())
    .map(([pick, outcome, value]) => new SettleCommand(pick, outcome, value)),
  fc.nat(7).map((pick) => new CancelCommand(pick)),
];

describe("JobQueue model-based properties", () => {
  it("keeps its invariants under any interleaving of enqueue, settle and cancel", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 3 }),
        fc.commands(commandArbitraries, { maxCommands: 40 }),
        async (maxConcurrency, commands) => {
          const sut = new QueueUnderTest(maxConcurrency);
          await fc.asyncModelRun(() => ({ model: {}, real: sut }), commands);
        },
      ),
      { numRuns: 300 },
    );
  });
});
