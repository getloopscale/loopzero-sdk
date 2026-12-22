/**
 * `ExpiringLeases`, the renewed lease a session store keeps in a database with no connection-bound
 * lock. The backend here is a map with expiry times on vitest's fake clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type ExpiringLeaseBackend, ExpiringLeases } from "../src/index.js";

class MapLeaseBackend implements ExpiringLeaseBackend {
  readonly leases = new Map<string, { token: string; expiresAt: number }>();
  failRenewals = false;

  async claim(agentId: string, token: string, ttlMs: number): Promise<boolean> {
    const current = this.leases.get(agentId);
    if (current !== undefined && current.expiresAt > Date.now()) return false;
    this.leases.set(agentId, { token, expiresAt: Date.now() + ttlMs });
    return true;
  }

  async renew(agentId: string, token: string, ttlMs: number): Promise<boolean> {
    if (this.failRenewals) throw new Error("connection reset");
    const current = this.leases.get(agentId);
    if (current?.token !== token || current.expiresAt <= Date.now()) return false;
    current.expiresAt = Date.now() + ttlMs;
    return true;
  }

  async drop(agentId: string, token: string): Promise<void> {
    if (this.leases.get(agentId)?.token === token) this.leases.delete(agentId);
  }
}

describe("ExpiringLeases", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("refuses a second holder with SessionBusyError and lets it in after release", async () => {
    const backend = new MapLeaseBackend();
    const first = new ExpiringLeases("test", backend, { ttlMs: 900 });
    const second = new ExpiringLeases("test", backend, { ttlMs: 900 });

    await first.acquire("agent");
    await expect(second.acquire("agent")).rejects.toMatchObject({ name: "SessionBusyError" });
    await first.release("agent");
    await expect(second.acquire("agent")).resolves.toBeUndefined();
    await second.releaseAll();
  });

  it("keeps a held lease alive past its ttl by renewing it", async () => {
    const backend = new MapLeaseBackend();
    const holder = new ExpiringLeases("test", backend, { ttlMs: 900 });
    const other = new ExpiringLeases("test", backend, { ttlMs: 900 });

    await holder.acquire("agent");
    await vi.advanceTimersByTimeAsync(5_000);

    await expect(other.acquire("agent")).rejects.toMatchObject({ name: "SessionBusyError" });
    await holder.release("agent");
  });

  it("ends a lease nobody renews, so a dead holder does not lock the session", async () => {
    const backend = new MapLeaseBackend();
    await backend.claim("agent", "crashed-process", 900);

    await vi.advanceTimersByTimeAsync(901);

    const next = new ExpiringLeases("test", backend, { ttlMs: 900 });
    await expect(next.acquire("agent")).resolves.toBeUndefined();
    await next.releaseAll();
  });

  it("rides out a failed renewal while the lease can still be unexpired", async () => {
    const backend = new MapLeaseBackend();
    const holder = new ExpiringLeases("test", backend, { ttlMs: 900 });
    await holder.acquire("agent");

    backend.failRenewals = true;
    await vi.advanceTimersByTimeAsync(300);
    backend.failRenewals = false;
    await vi.advanceTimersByTimeAsync(3_000);

    await expect(holder.release("agent")).resolves.toBeUndefined();
  });

  it("reports a lease lost while held when release is called", async () => {
    const warning = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
    const backend = new MapLeaseBackend();
    const holder = new ExpiringLeases("test", backend, { ttlMs: 900 });
    await holder.acquire("agent");

    backend.failRenewals = true;
    await vi.advanceTimersByTimeAsync(1_200);

    await expect(holder.release("agent")).rejects.toThrow(/lost before release: connection reset/);
    expect(warning).toHaveBeenCalledWith(
      expect.stringContaining('agent "agent"'),
      "SessionLeaseLost",
    );
    warning.mockRestore();
  });

  it("takes the lease again on acquire after losing it", async () => {
    const warning = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
    const backend = new MapLeaseBackend();
    const holder = new ExpiringLeases("test", backend, { ttlMs: 900 });
    await holder.acquire("agent");
    backend.leases.set("agent", { token: "stolen", expiresAt: 0 });
    await vi.advanceTimersByTimeAsync(300);

    await holder.acquire("agent");

    expect(backend.leases.get("agent")?.token).not.toBe("stolen");
    await holder.release("agent");
    warning.mockRestore();
  });

  it("refuses a renewal period that is not below the ttl", () => {
    expect(
      () => new ExpiringLeases("test", new MapLeaseBackend(), { ttlMs: 900, renewEveryMs: 900 }),
    ).toThrow(/below ttlMs/);
  });
});
