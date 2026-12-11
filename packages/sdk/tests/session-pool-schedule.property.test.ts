/**
 * Scheduled property test for the session pool.
 *
 * `fc.scheduler()` decides when every asynchronous step settles: `open`, the inner lease, the
 * agent factory, `dispose`, the generation write, the moment each call is made and the moment each
 * turn releases its lease. Each run is one interleaving of leases, resets and rebuilds on two keys,
 * and a failure shrinks to a short schedule that replays from its seed and path.
 *
 * What must hold for every interleaving:
 *
 * - no agent is disposed while a turn holds it, and no lease hands out a disposed agent;
 * - no agent is disposed twice;
 * - a lease asked for after a reset of its key resolved gets the new generation or a later one;
 * - every lease, reset and rebuild settles, so the pool never deadlocks;
 * - after `disposeAll`, every agent the pool caused to exist was disposed exactly once.
 */

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import type { AgentLease } from "../src/agent.js";
import type { GenerationStore, SessionPool } from "../src/session-pool.js";
import { createSessionPool, memoryGenerations } from "../src/session-pool.js";
import type { AgentOptions, SDKAgent } from "../src/types/agent.js";

type Operation = "lease" | "reset" | "rebuild";

interface PlannedOperation {
  readonly operation: Operation;
  readonly key: number;
  /** Made at a point the scheduler picks rather than up front. */
  readonly arrivesLater: boolean;
}

interface PoolSetup {
  /** Build agents with the `agent` factory instead of `open` plus the inner lease. */
  readonly useFactory: boolean;
  readonly maxOpen: number | undefined;
}

interface FakeAgent {
  readonly agentId: string;
  readonly serial: number;
  disposeCount: number;
  held: number;
}

const plannedOperations = fc.array(
  fc.record({
    operation: fc.constantFrom<Operation>("lease", "lease", "reset", "rebuild"),
    key: fc.nat(1),
    arrivesLater: fc.boolean(),
  }),
  { minLength: 1, maxLength: 10 },
);

const poolSetups = fc.record({
  useFactory: fc.boolean(),
  maxOpen: fc.option(fc.integer({ min: 1, max: 2 }), { nil: undefined }),
});

/** Drives one pool through one schedule and records every broken rule it observes. */
class PoolProbe {
  readonly violations: string[] = [];
  readonly agents: FakeAgent[] = [];
  readonly pool: SessionPool<undefined>;
  /** The agent object of each id not disposed yet. */
  readonly #live = new Map<string, SDKAgent>();
  readonly #resetsDone = new Map<string, number>();

  constructor(
    readonly scheduler: fc.Scheduler,
    setup: PoolSetup,
  ) {
    const generations = this.#scheduledGenerations(memoryGenerations());
    const pool = setup.useFactory
      ? createSessionPool<undefined>(
          {
            agent: async ({ agentId }) => {
              await this.#step(`factory ${agentId}`);
              return this.#newAgent(agentId);
            },
            maxOpen: setup.maxOpen,
            generations,
          },
          () => Promise.reject(new Error("the inner lease must not run when the factory is set")),
        )
      : createSessionPool<undefined>(
          {
            open: async (key) => {
              await this.#step(`open ${key}`);
              return { model: { id: "m" } } as never as AgentOptions;
            },
            maxOpen: setup.maxOpen,
            generations,
          },
          (agentId) => this.#innerLease(agentId),
        );
    this.pool = pool;
  }

  keyOf(key: number): string {
    return `k${String(key)}`;
  }

  #step(label: string): Promise<void> {
    return this.scheduler.schedule(Promise.resolve(), label);
  }

  #scheduledGenerations(inner: GenerationStore): GenerationStore {
    return {
      current: (key) => inner.current(key),
      next: async (key) => {
        await this.#step(`generation write ${key}`);
        return inner.next(key);
      },
    };
  }

  #newAgent(agentId: string): SDKAgent {
    const fake: FakeAgent = { agentId, serial: this.agents.length, disposeCount: 0, held: 0 };
    this.agents.push(fake);
    const dispose = async (): Promise<void> => {
      await this.#step(`dispose ${agentId}#${String(fake.serial)}`);
      if (fake.held > 0)
        this.violations.push(`${agentId}#${String(fake.serial)} disposed while held`);
      fake.disposeCount += 1;
      if (fake.disposeCount > 1)
        this.violations.push(`${agentId}#${String(fake.serial)} disposed twice`);
      if (this.#live.get(agentId) === agent) this.#live.delete(agentId);
    };
    const agent = { agentId, fake, dispose } as never as SDKAgent;
    this.#live.set(agentId, agent);
    return agent;
  }

  /** Like `Agent.lease`: one agent per id until it is disposed. */
  async #innerLease(agentId: string): Promise<AgentLease> {
    await this.#step(`inner lease ${agentId}`);
    const agent = this.#live.get(agentId) ?? this.#newAgent(agentId);
    return { agent, agentId, release: () => undefined };
  }

  static fakeOf(agent: SDKAgent): FakeAgent {
    return (agent as never as { fake: FakeAgent }).fake;
  }

  async #lease(key: string): Promise<void> {
    const minimumGeneration = this.#resetsDone.get(key) ?? 0;
    const lease = await this.pool.lease(key);
    const fake = PoolProbe.fakeOf(lease.agent);
    if (fake.disposeCount > 0) this.violations.push(`lease of ${key} got disposed ${fake.agentId}`);
    const generation = Number(lease.agentId.slice(lease.agentId.lastIndexOf("-g") + 2));
    if (generation < minimumGeneration) {
      this.violations.push(
        `lease of ${key} got generation ${String(generation)} after reset ${String(minimumGeneration)}`,
      );
    }
    fake.held += 1;
    await this.#step(`turn on ${lease.agentId}`);
    fake.held -= 1;
    lease.release();
  }

  async #reset(key: string): Promise<void> {
    await this.pool.reset(key);
    this.#resetsDone.set(key, (this.#resetsDone.get(key) ?? 0) + 1);
  }

  run(planned: PlannedOperation): Promise<void> {
    const key = this.keyOf(planned.key);
    if (planned.operation === "lease") return this.#lease(key);
    if (planned.operation === "reset") return this.#reset(key);
    this.pool.rebuild(key);
    return Promise.resolve();
  }

  issue(planned: PlannedOperation, index: number): Promise<void> {
    if (!planned.arrivesLater) return this.run(planned);
    return this.#step(`arrival of operation ${String(index)}`).then(() => this.run(planned));
  }
}

describe("session pool scheduled properties", () => {
  it("never disposes a held agent, never leaks one, and honours resets under any schedule", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.scheduler(),
        poolSetups,
        plannedOperations,
        async (scheduler, setup, operations: PlannedOperation[]) => {
          const probe = new PoolProbe(scheduler, setup);
          await scheduler.waitFor(
            Promise.all(operations.map((planned, index) => probe.issue(planned, index))),
          );

          const result = await scheduler.waitFor(probe.pool.disposeAll({ drainMs: 0 }));
          expect(result.stillRunning).toEqual([]);
          expect(probe.violations).toEqual([]);
          expect(probe.pool.heldIds()).toEqual([]);
          const notDisposedOnce = probe.agents
            .filter((agent) => agent.disposeCount !== 1)
            .map(
              (agent) =>
                `${agent.agentId}#${String(agent.serial)} disposed ${String(agent.disposeCount)} times`,
            );
          expect(notDisposedOnce).toEqual([]);
        },
      ),
      { numRuns: 300 },
    );
  });
});
