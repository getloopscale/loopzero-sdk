/**
 * A run in a project with no `.loopzero/` must not create one.
 *
 * `.loopzero/` in a project is where a person keeps what they write and commit: rules, skills,
 * hooks, personalities. Runtime state used to land there too (the agent registry, memory, the
 * transcript of every finished run), so the first run in any directory left a `.loopzero/` behind.
 * That state lives under `stateRoot(cwd)` now, and this is the end-to-end check of the symptom: a
 * real `Agent.create` + `send` with memory on, against a stub model, then a look at the project.
 */
import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Agent } from "../src/index.js";
import { stateRoot } from "../src/internal/persistence/paths.js";
import { textReply } from "./helpers/anthropic-sse.js";
import { removeTempDirRobust } from "./helpers/temp-workspace.js";

let cwd: string;
let server: Server | undefined;

async function startStub(): Promise<string> {
  const stub = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.statusCode = 200;
      res.setHeader("content-type", "text/event-stream");
      res.end(textReply("Noted."));
    });
  });
  await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()));
  server = stub;
  const addr = stub.address();
  if (typeof addr !== "object" || addr === null) throw new Error("bind failed");
  return `http://127.0.0.1:${addr.port}`;
}

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "lz-clean-project-"));
  process.env.ANTHROPIC_API_KEY = "sk-stub";
  process.env.ANTHROPIC_API_BASE_URL = await startStub();
});

afterEach(async () => {
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_BASE_URL;
  const stub = server;
  server = undefined;
  if (stub !== undefined) await new Promise<void>((r) => stub.close(() => r()));
  await removeTempDirRobust(cwd);
});

describe("a run in a project without .loopzero/", () => {
  it("keeps its state under stateRoot and leaves the project untouched", async () => {
    const agent = await Agent.create({
      apiKey: "user-clean-project",
      model: { id: "claude-sonnet-4-6" },
      local: { cwd, settingSources: ["project"] },
      memory: { enabled: true },
    });
    const result = await (await agent.send("Remember: the deploy target is staging.")).wait();
    // Dispose drains the fire-and-forget writes (registry, run transcript, session summary), so
    // the assertion below sees everything the run was going to write.
    await agent.dispose();

    expect(result.status).toBe("finished");
    expect(existsSync(join(cwd, ".loopzero"))).toBe(false);
    expect(existsSync(join(stateRoot(cwd), "agents", "registry.json"))).toBe(true);
    expect(existsSync(join(stateRoot(cwd), "memory"))).toBe(true);
  });
});
