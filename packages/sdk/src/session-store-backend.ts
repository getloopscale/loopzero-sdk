/**
 * Helpers for `SessionStore` backends over a database with no lock tied to a connection, such as
 * Redis, MongoDB or DynamoDB. The lease there is a record with an expiry that the holder keeps
 * renewing, so a process that dies stops renewing and the lease ends by itself.
 *
 * @public
 */
import { randomUUID } from "node:crypto";

import { SessionBusyError } from "./internal/persistence/session-writer.js";

/**
 * The three writes an expiring lease needs. Each is one atomic operation of the database, keyed by
 * the agent and guarded by the token, so a holder never renews or drops a lease another took.
 *
 * @public
 */
export interface ExpiringLeaseBackend {
  /** Take the lease when nobody holds it, or the holder's expiry passed. Resolve whether it was taken. */
  claim(agentId: string, token: string, ttlMs: number): Promise<boolean>;
  /** Push the expiry forward when `token` still holds the lease. Resolve whether it does. */
  renew(agentId: string, token: string, ttlMs: number): Promise<boolean>;
  /** Remove the lease when `token` still holds it; a lease someone else holds stays. */
  drop(agentId: string, token: string): Promise<void>;
}

/** Options for {@link ExpiringLeases}. @public */
export interface ExpiringLeasesOptions {
  /** How long a lease lasts without a renewal. Default 30 000 ms. */
  readonly ttlMs?: number;
  /** How often the holder renews. Default a third of `ttlMs`. */
  readonly renewEveryMs?: number;
}

interface HeldLease {
  readonly token: string;
  readonly timer: NodeJS.Timeout;
  /** When the backend last confirmed the lease: the claim, then each renewal. */
  confirmedAt: number;
  lost: Error | undefined;
}

/**
 * The single-writer lease of a `SessionStore`, kept as an expiring record that a timer renews.
 * `acquire` and `release` follow the `SessionStore` contract: a lease another holder has rejects
 * with `SessionBusyError`, and `release` rejects when the lease was lost while held, because the
 * session went unprotected from that moment.
 *
 * @public
 */
export class ExpiringLeases {
  private readonly held = new Map<string, Promise<HeldLease>>();
  private readonly ttlMs: number;
  private readonly renewEveryMs: number;

  /**
   * @param label Names the store in errors and warnings, such as `"redis:agents"`.
   */
  constructor(
    private readonly label: string,
    private readonly backend: ExpiringLeaseBackend,
    options: ExpiringLeasesOptions = {},
  ) {
    this.ttlMs = options.ttlMs ?? 30_000;
    this.renewEveryMs = options.renewEveryMs ?? Math.floor(this.ttlMs / 3);
    if (!Number.isInteger(this.ttlMs) || this.ttlMs <= 0) {
      throw new TypeError(`ExpiringLeases: ttlMs must be a positive integer, got ${this.ttlMs}`);
    }
    if (
      !Number.isInteger(this.renewEveryMs) ||
      this.renewEveryMs <= 0 ||
      this.renewEveryMs >= this.ttlMs
    ) {
      throw new TypeError(
        `ExpiringLeases: renewEveryMs must be a positive integer below ttlMs (${this.ttlMs}), got ${this.renewEveryMs}`,
      );
    }
  }

  /** Take the lease on `agentId`. Holding it already is a no-op, unless it was lost. */
  async acquire(agentId: string): Promise<void> {
    const current = this.held.get(agentId);
    if (current !== undefined) {
      const lease = await current;
      if (lease.lost === undefined) return;
      clearInterval(lease.timer);
      this.held.delete(agentId);
    }
    const taking = this.take(agentId);
    this.held.set(agentId, taking);
    try {
      await taking;
    } catch (error) {
      this.held.delete(agentId);
      throw error;
    }
  }

  /** Give up the lease on `agentId`. A no-op when not held; rejects when it was lost while held. */
  async release(agentId: string): Promise<void> {
    const current = this.held.get(agentId);
    if (current === undefined) return;
    this.held.delete(agentId);
    const lease = await current;
    clearInterval(lease.timer);
    if (lease.lost !== undefined) {
      throw new Error(
        `${this.label}: the lease on agent "${agentId}" was lost before release: ${lease.lost.message}`,
        { cause: lease.lost },
      );
    }
    await this.backend.drop(agentId, lease.token);
  }

  /** Release every lease held; rejects with the first failure after trying them all. */
  async releaseAll(): Promise<void> {
    const failures: unknown[] = [];
    for (const agentId of [...this.held.keys()]) {
      await this.release(agentId).catch((error: unknown) => failures.push(error));
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) {
      throw new AggregateError(
        failures,
        `${this.label}: ${failures.length} leases failed to release`,
      );
    }
  }

  private async take(agentId: string): Promise<HeldLease> {
    const token = randomUUID();
    if (!(await this.backend.claim(agentId, token, this.ttlMs))) {
      throw new SessionBusyError(`${this.label}/${agentId}`);
    }
    const startedAt = Date.now();
    const lease: HeldLease = {
      token,
      confirmedAt: startedAt,
      lost: undefined,
      timer: setInterval(() => {
        const attemptAt = Date.now();
        this.backend.renew(agentId, token, this.ttlMs).then(
          (still) => {
            if (still) lease.confirmedAt = attemptAt;
            else this.lose(agentId, lease, new Error("the lease expired and is no longer held"));
          },
          (error: unknown) => {
            // A failed renewal is retried on the next tick while the lease can still be unexpired.
            if (Date.now() - lease.confirmedAt < this.ttlMs) return;
            this.lose(agentId, lease, error instanceof Error ? error : new Error(String(error)));
          },
        );
      }, this.renewEveryMs),
    };
    lease.timer.unref();
    return lease;
  }

  private lose(agentId: string, lease: HeldLease, error: Error): void {
    if (lease.lost !== undefined) return;
    lease.lost = error;
    clearInterval(lease.timer);
    process.emitWarning(
      `${this.label}: the lease on agent "${agentId}" could not be renewed and is lost: ${error.message}`,
      "SessionLeaseLost",
    );
  }
}
