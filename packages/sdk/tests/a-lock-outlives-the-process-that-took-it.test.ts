import { mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

import {
  acquireInstanceLock,
  InstanceLockedError,
} from "../src/internal/persistence/instance-lock.js";
import {
  acquireSessionWriter,
  SessionBusyError,
  sessionHasWriter,
} from "../src/internal/persistence/session-writer.js";
import { removeTempDirRobustSync } from "./helpers/temp-workspace.js";

const newDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "lock-owner-"));
  onTestFinished(() => {
    removeTempDirRobustSync(dir);
  });
  return dir;
};

/** Before this process and its parent started. */
const LONG_AGO = Date.now() - 30 * 24 * 3_600_000;

const sessionLockedBy = (pid: number, mtime: number): string => {
  const path = join(newDir(), "s.jsonl");
  writeFileSync(`${path}.writer.lock`, JSON.stringify({ pid, hostname: hostname(), mtime }));
  return path;
};

const instanceLockedBy = (pid: number, writtenAt: number): string => {
  const path = join(newDir(), "state.lock");
  writeFileSync(path, JSON.stringify({ pid, nonce: "earlier" }));
  utimesSync(path, writtenAt / 1000, writtenAt / 1000);
  return path;
};

describe("a lock left by a killed process whose pid was given out again", () => {
  it("frees the session for the process that now has the pid, as in a restarted container", async () => {
    const path = sessionLockedBy(process.pid, LONG_AGO);
    expect(sessionHasWriter(path)).toBe(false);
    const lease = await acquireSessionWriter(path);
    expect(JSON.parse(readFileSync(`${path}.writer.lock`, "utf8")).mtime).toBeGreaterThan(LONG_AGO);
    await expect(acquireSessionWriter(path)).rejects.toBeInstanceOf(SessionBusyError);
    await lease.release();
  });

  it("frees the state directory for the process that now has the pid", async () => {
    const path = instanceLockedBy(process.pid, LONG_AGO);
    const lock = await acquireInstanceLock(".", { path });
    await expect(acquireInstanceLock(".", { path })).rejects.toBeInstanceOf(InstanceLockedError);
    await lock.release();
  });

  it.runIf(process.platform === "linux")(
    "frees both when another process has the pid",
    async () => {
      const lease = await acquireSessionWriter(sessionLockedBy(process.ppid, LONG_AGO));
      await lease.release();
      const lock = await acquireInstanceLock(".", {
        path: instanceLockedBy(process.ppid, LONG_AGO),
      });
      await lock.release();
    },
  );

  it("stays with an owner that was running when it wrote the lock", async () => {
    await expect(
      acquireSessionWriter(sessionLockedBy(process.ppid, Date.now())),
    ).rejects.toBeInstanceOf(SessionBusyError);
    await expect(
      acquireInstanceLock(".", { path: instanceLockedBy(process.ppid, Date.now()) }),
    ).rejects.toBeInstanceOf(InstanceLockedError);
  });
});
