/**
 * The two {@link AgentRunLeases} stores the SDK ships: one in memory, for a single process and tests,
 * and one in a directory, for every process on one machine.
 *
 * Internal module, not part of the public API.
 */

import { mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { AgentRunLeaseRecord, AgentRunLeases } from "../../types/agent-run-leases.js";
import { atomicWriteJson } from "../persistence/atomic-write.js";
import { withFileLock } from "../persistence/file-lock.js";
import { lockOwnerAlive } from "../persistence/lock-owner-alive.js";

/** Where one store keeps its leases; the rules on top of it are the same for every store. */
interface LeaseSlots {
  read(agentId: string): Promise<AgentRunLeaseRecord | undefined>;
  write(lease: AgentRunLeaseRecord): Promise<void>;
  remove(agentId: string): Promise<void>;
  list(): Promise<AgentRunLeaseRecord[]>;
  /** Run `fn` with no other change to this agent's lease in between, across every process. */
  exclusive<T>(agentId: string, fn: () => Promise<T>): Promise<T>;
}

function leasesOver(slots: LeaseSlots): AgentRunLeases {
  const hold = (agentId: string, runId: string, leaseMs: number) =>
    slots.write({ agentId, runId, until: Date.now() + leaseMs });
  return {
    claim: (agentId, runId, leaseMs) =>
      slots.exclusive(agentId, async () => {
        const held = await slots.read(agentId);
        if (held !== undefined && held.runId !== runId && held.until > Date.now()) return false;
        await hold(agentId, runId, leaseMs);
        return true;
      }),
    takeOver: (agentId, runId, leaseMs) =>
      slots.exclusive(agentId, async () => {
        const held = await slots.read(agentId);
        if (held === undefined || held.until > Date.now()) return false;
        await hold(agentId, runId, leaseMs);
        return true;
      }),
    renew: (agentId, runId, leaseMs) =>
      slots.exclusive(agentId, async () => {
        const held = await slots.read(agentId);
        if (held?.runId !== runId) return false;
        await hold(agentId, runId, leaseMs);
        return true;
      }),
    release: (agentId, runId) =>
      slots.exclusive(agentId, async () => {
        if ((await slots.read(agentId))?.runId === runId) await slots.remove(agentId);
      }),
    expired: async () => {
      const now = Date.now();
      return (await slots.list()).filter((lease) => lease.until <= now);
    },
  };
}

/**
 * Leases kept in this process's memory: enough for one process, and for tests. A turn of a process
 * that died cannot be found with it. @public
 */
export function createInMemoryAgentRunLeases(): AgentRunLeases {
  const held = new Map<string, AgentRunLeaseRecord>();
  const queues = new Map<string, Promise<unknown>>();
  return leasesOver({
    read: async (agentId) => held.get(agentId),
    write: async (lease) => {
      held.set(lease.agentId, lease);
    },
    remove: async (agentId) => {
      held.delete(agentId);
    },
    list: async () => [...held.values()],
    exclusive: (agentId, fn) => {
      const next = (queues.get(agentId) ?? Promise.resolve()).then(fn, fn);
      queues.set(
        agentId,
        next.then(
          () => undefined,
          () => undefined,
        ),
      );
      return next;
    },
  });
}

/** A lease file's name: the agent id, kept to characters every file system accepts. */
function leaseFile(dir: string, agentId: string): string {
  return join(dir, `${encodeURIComponent(agentId)}.json`);
}

function parseLease(text: string, path: string): AgentRunLeaseRecord {
  const value = JSON.parse(text) as Partial<AgentRunLeaseRecord>;
  if (
    typeof value.agentId !== "string" ||
    typeof value.runId !== "string" ||
    typeof value.until !== "number"
  ) {
    throw new Error(`agent run lease ${path} is not a lease record: ${text.slice(0, 200)}`);
  }
  return { agentId: value.agentId, runId: value.runId, until: value.until };
}

async function readLeaseFile(
  path: string,
  singleProcess: boolean,
): Promise<AgentRunLeaseRecord | undefined> {
  try {
    const lease = parseLease(await readFile(path, "utf8"), path);
    if (!singleProcess || lockOwnerAlive(process.pid, (await stat(path)).mtimeMs)) return lease;
    // Written before this process started, by one that is gone: it ended there.
    return { ...lease, until: 0 };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}

/**
 * Leases kept as one JSON file per agent in `dir`, shared by every process on this machine that
 * names the same directory. Each change holds a lock file, so two processes that find the same
 * ended lease cannot both take it over.
 *
 * With `singleProcess`, the caller says that one process at a time uses `dir`. A lease from before
 * this process started has then ended, so a restart recovers a turn at once and not when the lease
 * of the killed process runs out. Never set it where two processes can run together: the second one
 * would run a turn the first is still in. @public
 */
export function createFileAgentRunLeases(
  dir: string,
  options: { readonly singleProcess?: boolean } = {},
): AgentRunLeases {
  const readLease = (path: string) => readLeaseFile(path, options.singleProcess === true);
  return leasesOver({
    read: (agentId) => readLease(leaseFile(dir, agentId)),
    write: (lease) => atomicWriteJson(leaseFile(dir, lease.agentId), lease),
    remove: (agentId) => rm(leaseFile(dir, agentId), { force: true }),
    list: async () => {
      let names: string[];
      try {
        names = await readdir(dir);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw err;
      }
      const leases = await Promise.all(
        names.filter((n) => n.endsWith(".json")).map((n) => readLease(join(dir, n))),
      );
      return leases.filter((l): l is AgentRunLeaseRecord => l !== undefined);
    },
    exclusive: async (agentId, fn) => {
      // The lock file sits beside the lease file, so the directory must exist before either.
      await mkdir(dir, { recursive: true });
      // A lease change holds this lock for milliseconds, so a lock older than two seconds belongs
      // to a process that died holding it (the lock's own minimum). Recoverers woken by the same
      // timer all reach it at once: they wait, at random, rather than fail the takeover.
      return withFileLock(leaseFile(dir, agentId), fn, {
        stale: 2_000,
        retries: 20,
        randomize: true,
      });
    },
  });
}
