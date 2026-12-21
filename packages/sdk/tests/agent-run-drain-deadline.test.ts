/**
 * `drainAgentRuns` past its deadline: the turn still running keeps its lease unreleased, so the
 * lease ends and another process can recover the turn, even after the agent is disposed.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Agent, createInMemoryAgentRunLeases, drainAgentRuns } from "../src/index.js";
import { useTempCwd } from "./helpers/temp-workspace.js";

useTempCwd("loopzero-agent-run-drain-deadline-");

let server: Server;
let arrived: () => void = () => undefined;

beforeEach(async () => {
  // Never answers: the turn is still at the model when the deadline passes.
  server = createServer((req) => {
    req.resume();
    req.on("end", () => arrived());
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.ANTHROPIC_API_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  delete process.env.ANTHROPIC_API_BASE_URL;
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});

describe("draining past the deadline", () => {
  it("leaves the running turn's lease to end unreleased", async () => {
    const leases = createInMemoryAgentRunLeases();
    const agent = await Agent.create({
      agentId: "agent-drain-deadline",
      apiKey: "sk-stub",
      model: { id: "claude-sonnet-4-6" },
      providers: { routes: [{ capability: "chat", provider: "anthropic" }] },
      local: { cwd: process.cwd() },
      runLeases: leases,
      runLeaseMs: 200,
    });
    const atModel = new Promise<void>((r) => {
      arrived = r;
    });
    await agent.send("hello");
    await atModel;

    const drained = await drainAgentRuns({ timeoutMs: 50 });
    await agent.dispose();
    // The lease lasted 200 ms from its last renewal; past that it reads as an interrupted turn.
    await new Promise((r) => setTimeout(r, 400));

    expect(drained).toEqual({ finished: 0, abandoned: 1 });
    expect((await leases.expired()).map((l) => l.agentId)).toEqual(["agent-drain-deadline"]);
  });
});
