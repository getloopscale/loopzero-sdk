/**
 * Scheduled property test for `withCwdMutex`.
 *
 * `fc.scheduler()` hands fast-check the order in which every job's promise settles, so each run
 * explores a different interleaving of calls on a few shared keys, and a failure shrinks to a
 * short schedule that replays from its seed and path. No timers are involved.
 *
 * What must hold for every interleaving:
 *
 * - two calls with the same key never run at the same time;
 * - calls with the same key start in the order they were made, including calls made while
 *   earlier ones are running or have just finished;
 * - a rejection reaches only the caller whose function rejected, and the next call still runs;
 * - every call settles once the schedule is drained, and the key map is empty afterwards;
 * - a call on one key is never held back by a call on another key.
 */

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  pendingCwdMutexKeyCount,
  withCwdMutex,
} from "../../../src/internal/persistence/cwd-mutex.js";

interface PlannedCall {
  readonly key: number;
  readonly fails: boolean;
  /** Made at a point the scheduler picks, so it can land after the queue of its key moved on. */
  readonly arrivesLater: boolean;
}

const plannedCalls = fc.array(
  fc.record({ key: fc.nat(2), fails: fc.boolean(), arrivesLater: fc.boolean() }),
  {
    minLength: 1,
    maxLength: 12,
  },
);

let runCounter = 0;

interface CallRecord {
  readonly key: string;
  readonly index: number;
}

type CallOutcome = { ok: true; value: number } | { ok: false; message: string };

/** Records, for one run, which calls were made, which started, and every overlap on a key. */
class MutexProbe {
  readonly made: CallRecord[] = [];
  readonly started: CallRecord[] = [];
  readonly overlaps: Array<CallRecord & { activeOnKey: number }> = [];
  readonly #active = new Map<string, number>();

  constructor(
    readonly scheduler: fc.Scheduler,
    readonly runId: number,
  ) {}

  keyOf(key: number): string {
    return `cwd-mutex-schedule-${String(this.runId)}-${String(key)}`;
  }

  #enter(key: string, index: number): void {
    const activeOnKey = (this.#active.get(key) ?? 0) + 1;
    this.#active.set(key, activeOnKey);
    if (activeOnKey > 1) this.overlaps.push({ key, index, activeOnKey });
    this.started.push({ key, index });
  }

  #leave(key: string): void {
    this.#active.set(key, (this.#active.get(key) ?? 1) - 1);
  }

  async #body(key: string, index: number, fails: boolean): Promise<number> {
    this.#enter(key, index);
    try {
      await this.scheduler.schedule(Promise.resolve(), `call ${String(index)} on ${key}`);
      if (fails) throw new Error(`call ${String(index)} failed`);
      return index;
    } finally {
      this.#leave(key);
    }
  }

  call(planned: PlannedCall, index: number): Promise<CallOutcome> {
    const key = this.keyOf(planned.key);
    this.made.push({ key, index });
    return withCwdMutex(key, () => this.#body(key, index, planned.fails)).then(
      (value): CallOutcome => ({ ok: true, value }),
      (error: unknown): CallOutcome => ({ ok: false, message: (error as Error).message }),
    );
  }

  /** Make the call now, or at a point the scheduler picks. */
  issue(planned: PlannedCall, index: number): Promise<CallOutcome> {
    if (!planned.arrivesLater) return this.call(planned, index);
    return this.scheduler
      .schedule(Promise.resolve(), `arrival of call ${String(index)}`)
      .then(() => this.call(planned, index));
  }

  orderOn(records: CallRecord[], key: number): number[] {
    return records.filter((entry) => entry.key === this.keyOf(key)).map((entry) => entry.index);
  }
}

describe("withCwdMutex scheduled properties", () => {
  it("serializes each key in call order under any settle order", async () => {
    await fc.assert(
      fc.asyncProperty(fc.scheduler(), plannedCalls, async (scheduler, calls: PlannedCall[]) => {
        runCounter += 1;
        const probe = new MutexProbe(scheduler, runCounter);
        const outcomes = calls.map((call, index) => probe.issue(call, index));

        // A queued call schedules its task only once the call ahead of it settles, so drain the
        // scheduler until every outcome is in rather than once.
        const settled = await scheduler.waitFor(Promise.all(outcomes));
        expect(probe.overlaps).toEqual([]);

        const expectedOutcomes = calls.map(
          (call, index): CallOutcome =>
            call.fails
              ? { ok: false, message: `call ${String(index)} failed` }
              : { ok: true, value: index },
        );
        expect(settled).toEqual(expectedOutcomes);

        for (let key = 0; key <= 2; key += 1) {
          expect(probe.orderOn(probe.started, key)).toEqual(probe.orderOn(probe.made, key));
        }

        // Let the tail cleanup callbacks run before reading the key map.
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(pendingCwdMutexKeyCount()).toBe(0);
      }),
      { numRuns: 300 },
    );
  });

  it("never holds a key back behind a call on another key", async () => {
    await fc.assert(
      fc.asyncProperty(plannedCalls, async (calls: PlannedCall[]) => {
        runCounter += 1;
        const blockedKey = `cwd-mutex-blocked-${String(runCounter)}`;
        let unblock: (() => void) | undefined;
        const blocker = withCwdMutex(
          blockedKey,
          () => new Promise<void>((resolve) => (unblock = resolve)),
        );

        const others = calls.map((call, index) =>
          withCwdMutex(
            `cwd-mutex-free-${String(runCounter)}-${String(call.key)}`,
            async () => index,
          ),
        );
        await expect(Promise.all(others)).resolves.toEqual(calls.map((_, index) => index));

        unblock?.();
        await blocker;
      }),
      { numRuns: 100 },
    );
  });
});
