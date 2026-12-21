/**
 * A durable turn (`AgentOptions.runLeases`) runs only while its agent's lease is free, and leaves the
 * lease free when it ends.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Agent, type AgentRunLeases, createInMemoryAgentRunLeases } from "../src/index.js";
import {
  blockStop,
  messageStart,
  messageStop,
  textBlockStart,
  textDelta,
} from "./helpers/anthropic-sse.js";
import { useTempCwd } from "./helpers/temp-workspace.js";

useTempCwd("loopzero-durable-turn-lease-");

let server: Server;
let baseUrl = "";

beforeEach(async () => {
  server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.setHeader("content-type", "text/event-stream");
      res.end(messageStart() + textBlockStart() + textDelta("hi") + blockStop() + messageStop());
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.ANTHROPIC_API_BASE_URL = baseUrl;
});

afterEach(async () => {
  delete process.env.ANTHROPIC_API_BASE_URL;
  await new Promise<void>((r) => server.close(() => r()));
});

function create(agentId: string, runLeases: AgentRunLeases) {
  return Agent.create({
    agentId,
    apiKey: "sk-stub",
    model: { id: "claude-sonnet-4-6" },
    providers: { routes: [{ capability: "chat", provider: "anthropic" }] },
    local: { cwd: process.cwd() },
    runLeases,
    runLeaseMs: 60_000,
  });
}

describe("a durable turn", () => {
  it("is refused while another run holds the agent's lease", async () => {
    const leases = createInMemoryAgentRunLeases();
    const agent = await create("agent-held", leases);
    expect(await leases.claim("agent-held", "run-in-another-process", 60_000)).toBe(true);

    await expect(agent.send("hello")).rejects.toMatchObject({
      name: "ConfigurationError",
      code: "agent_run_in_progress",
    });
  });

  it("releases the lease when the turn ends", async () => {
    const leases = createInMemoryAgentRunLeases();
    const agent = await create("agent-free", leases);

    const result = await (await agent.send("hello")).wait();
    await agent.dispose();

    expect(result.status).toBe("finished");
    expect(await leases.claim("agent-free", "next-run", 60_000)).toBe(true);
    expect(await leases.expired()).toEqual([]);
  });

  it("has given the lease up by the time wait() resolves", async () => {
    const leases = createInMemoryAgentRunLeases();
    const agent = await create("agent-exits", leases);

    await (await agent.send("hello")).wait();
    // A process may exit right here: the lease must not be left for a recoverer to take.
    const free = await leases.claim("agent-exits", "next-run", 60_000);
    await agent.dispose();

    expect(free).toBe(true);
  });

  it("refuses to recover a turn whose lease is still held", async () => {
    const leases = createInMemoryAgentRunLeases();
    const agent = await create("agent-live", leases);
    await leases.claim("agent-live", "run-still-alive", 60_000);

    await expect(agent.send("", { recoverInterruptedTurn: true })).rejects.toMatchObject({
      name: "ConfigurationError",
      code: "agent_run_not_interrupted",
    });
  });
});
