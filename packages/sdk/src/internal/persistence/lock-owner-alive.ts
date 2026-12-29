/**
 * Is the process that wrote a lock still running?
 *
 * `kill(pid, 0)` only says that SOME process has the number. A container gives its main process the
 * same pid on every start, so after a `SIGKILL` the new process found its own number in the old lock
 * and took itself for a live owner, for good. A reboot reuses numbers the same way. A process that
 * started after the lock was written did not write it, so the start time settles both.
 *
 * Every process contending for a lock must share one pid namespace.
 *
 * Internal module, not part of the public API.
 */

import { readFileSync } from "node:fs";
import { isMainThread } from "node:worker_threads";

/** `/proc` counts in ticks of 1/100 s on every platform Node runs on. */
const TICKS_PER_SECOND = 100;

/** Room for a clock set forward after the lock was written. A live owner must never lose its lock. */
const CLOCK_ADJUSTMENT_MS = 5_000;

function pidExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // `EPERM` means it exists and belongs to another user.
    return (err as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** When `pid` started, in epoch milliseconds. `undefined` where the platform does not say. */
function startedAt(pid: number): number | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    // The command name may hold spaces and parentheses, so fields are counted after the last `)`.
    const ticks = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);
    const uptime = Number(readFileSync("/proc/uptime", "utf8").split(" ")[0]);
    const started = Date.now() - (uptime - ticks / TICKS_PER_SECOND) * 1000;
    return Number.isFinite(started) ? started : undefined;
  } catch {
    // No `/proc` (macOS, Windows) or a hidden one: the pid alone decides, as it always did.
    return undefined;
  }
}

/** Whether process `pid`, which wrote a lock at `writtenAt` (epoch ms), is still running. */
export function lockOwnerAlive(pid: number, writtenAt: number): boolean {
  if (pid === process.pid) {
    // In a worker, `timeOrigin` is the start of the thread and not of the process.
    return !isMainThread || writtenAt >= Math.floor(performance.timeOrigin);
  }
  if (!pidExists(pid)) return false;
  const started = startedAt(pid);
  return started === undefined || started <= writtenAt + CLOCK_ADJUSTMENT_MS;
}
