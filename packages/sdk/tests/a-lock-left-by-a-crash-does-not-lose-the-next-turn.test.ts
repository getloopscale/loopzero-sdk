import { mkdirSync, mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

import { FsSessionStore } from "../src/internal/persistence/fs-session-store.js";
import { transcriptPath } from "../src/internal/persistence/session-transcript.js";
import type { SessionRecord } from "../src/types/session-store.js";

let base: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "crash-lock-"));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const record: SessionRecord = {
  type: "user",
  uuid: "11111111-1111-4111-8111-111111111111",
  parentUuid: null,
  sessionId: "agent-1",
  timestamp: "2026-12-31T00:00:00.000Z",
  message: { role: "user", content: [{ type: "text", text: "after the crash" }] },
};

it("writes a turn although a process killed four seconds ago left its lock", async () => {
  const path = transcriptPath(base, "/work", "agent-1");
  mkdirSync(dirname(path), { recursive: true });
  // What proper-lockfile leaves when its process gets SIGKILL in the middle of a write.
  mkdirSync(`${path}.lock`);
  const killedAt = new Date(Date.now() - 4_000);
  utimesSync(`${path}.lock`, killedAt, killedAt);

  const store = new FsSessionStore({ baseDir: base, cwd: "/work" });
  await store.appendRecords("agent-1", [record]);

  expect((await store.readRecords("agent-1")).map((one) => one.uuid)).toEqual([record.uuid]);
}, 20_000);
