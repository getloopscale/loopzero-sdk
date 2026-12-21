/**
 * `drainAgentRuns`, for a process that shuts down: it waits for the durable turns running, refuses
 * new ones, and past its deadline leaves the leases of the turns still running to end unreleased.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  Agent,
  type AgentRunLeases,
  createInMemoryAgentRunLeases,
  drainAgentRuns,
} from "../src/index.js";
import {
  blockStop,
  messageStart,
  messageStop,
  textBlockStart,
  textDelta,
} from "./helpers/anthropic-sse.js";
import { useTempCwd } from "./helpers/temp-workspace.js";

useTempCwd("loopzero-agent-run-drain-");

let server: Server;
/** Each request waits here until the test answers it. */
const waiting: Array<() => void> = [];
let arrived: () => void = () => undefined;

beforeEach(async () => {
  server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      waiting.push(() => {
        res.setHeader("content-type", "text/event-stream");
        res.end(messageStart() + textBlockStart() + textDelta("hi") + blockStop() + messageStop());
      });
      arrived();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.ANTHROPIC_API_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  for (const answer of waiting.splice(0)) answer();
  delete process.env.ANTHROPIC_API_BASE_URL;
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});

function create(agentId: string, runLeases: AgentRunLeases, runLeaseMs = 60_000) {
  return Agent.create({
    agentId,
    apiKey: "sk-stub",
    model: { id: "claude-sonnet-4-6" },
    providers: { routes: [{ capability: "chat", provider: "anthropic" }] },
    local: { cwd: process.cwd() },
    runLeases,
    runLeaseMs,
  });
}

/** Start a turn and resolve once its model request is waiting on the stub. */
async function startTurn(agent: Awaited<ReturnType<typeof create>>) {
  const atModel = new Promise<void>((r) => {
    arrived = r;
  });
  const run = await agent.send("hello");
  await atModel;
  return run;
}

// The drain is process-wide and one-way, so the cases run in order in this file only.
describe.sequential("draining durable turns", () => {
  it("waits for a running turn to end within the deadline", async () => {
    const leases = createInMemoryAgentRunLeases();
    const run = await startTurn(await create("agent-drain-wait", leases));

    const drained = drainAgentRuns({ timeoutMs: 10_000 });
    waiting.shift()?.();

    expect(await drained).toEqual({ finished: 1, abandoned: 0 });
    expect((await run.wait()).status).toBe("finished");
    expect(await leases.claim("agent-drain-wait", "next-run", 60_000)).toBe(true);
  });

  it("refuses a new durable turn once draining", async () => {
    const agent = await create("agent-drain-refused", createInMemoryAgentRunLeases());

    await expect(agent.send("hello")).rejects.toMatchObject({ code: "agent_runs_draining" });
  });
});
