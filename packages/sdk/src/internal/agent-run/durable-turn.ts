/**
 * The lease and the checkpoints of one durable turn: a local agent created with
 * `AgentOptions.runLeases` holds its turn under a lease and writes each step as it finishes.
 *
 * Internal module, not part of the public API.
 */

import { ConfigurationError } from "../../errors.js";
import type { AgentOptions } from "../../types/agent.js";
import type { Run, RunResult, SendOptions } from "../../types/run.js";
import type { SessionStore } from "../../types/session-store.js";
import { diag } from "../diagnostics.js";
import { flushSessionWrites } from "../session/agent-session.js";
import type { TranscriptLocation } from "../session/agent-session-store.js";
import { DEFAULT_RUN_LEASE_MS, type HeldRunLease, holdRunLease } from "./held-run-lease.js";
import { isDrainingAgentRuns, trackDurableTurn } from "./running-turns.js";
import { TurnCheckpoint } from "./turn-checkpoint.js";

export function isRecoveringSend(options: SendOptions): boolean {
  return options.recoverInterruptedTurn === true;
}

export interface DurableTurn {
  readonly checkpoint: TurnCheckpoint;
  readonly lease: HeldRunLease;
  /**
   * Once the turn's writes are queued: wait for them, give the lease up and settle the turn for
   * `recoverAgentRuns`. A failure is reported and not thrown: the turn's own outcome stands, and the
   * lease ends by itself.
   */
  finish(): Promise<void>;
  /** Resolves once {@link DurableTurn.finish} has run. */
  readonly settled: Promise<void>;
}

/**
 * The run the caller of a durable turn holds: `wait()` resolves once the turn's last step is
 * written and its lease given up, so a process that exits right after it leaves nothing for
 * `recoverAgentRuns` to continue.
 */
export function waitForDurableTurn(run: Run, settled: Promise<void>): Run {
  let result: Promise<RunResult> | undefined;
  const wait: Run["wait"] = () => {
    result ??= run.wait().then(async (value) => {
      await settled;
      return value;
    });
    return result;
  };
  return new Proxy(run, {
    get(target, prop, receiver) {
      if (prop === "wait") return wait;
      return Reflect.get(target, prop, receiver);
    },
  });
}

/**
 * Take the lease of a durable turn and prepare its checkpoints. `undefined` for an agent without
 * `runLeases`, whose turns are written once, when they end.
 */
export async function beginDurableTurn(args: {
  agentOptions: AgentOptions;
  sendOptions: SendOptions;
  store: SessionStore;
  loc: TranscriptLocation;
  userText: string;
  userSentAt: Date;
}): Promise<DurableTurn | undefined> {
  const leases = args.agentOptions.runLeases;
  const recovering = isRecoveringSend(args.sendOptions);
  if (leases === undefined) {
    if (!recovering) return undefined;
    throw new ConfigurationError(
      `agent "${args.loc.agentId}" has no runLeases, so it has no interrupted turn to recover.`,
      { code: "agent_run_not_interrupted" },
    );
  }
  if (isDrainingAgentRuns()) {
    throw new ConfigurationError(
      `agent "${args.loc.agentId}" cannot start a turn: this process is shutting down.`,
      { code: "agent_runs_draining" },
    );
  }
  const lease = await holdRunLease(leases, args.loc.agentId, {
    leaseMs: args.agentOptions.runLeaseMs ?? DEFAULT_RUN_LEASE_MS,
    takeOver: recovering,
  });
  let settle: () => void = () => undefined;
  const settled = new Promise<void>((done) => {
    settle = done;
  });
  trackDurableTurn(args.loc.agentId, lease, settled);
  const checkpoint = new TurnCheckpoint({
    store: args.store,
    loc: args.loc,
    sessionId: args.loc.agentId,
    userText: args.userText,
    userSentAt: args.userSentAt,
    ...(args.sendOptions.origin !== undefined ? { origin: args.sendOptions.origin } : {}),
    resumed: recovering || args.sendOptions.toolDecisions !== undefined,
  });
  const finish = async (): Promise<void> => {
    try {
      await flushSessionWrites();
      await lease.release();
    } catch (err) {
      diag(
        `[loopzero-sdk] the lease of run ${lease.runId} was not released: ${err instanceof Error ? err.message : String(err)}\n`,
      );
    } finally {
      settle();
    }
  };
  return { checkpoint, lease, finish, settled };
}
