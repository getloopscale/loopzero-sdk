import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { Agent } from "../src/agent.js";
import { Tool } from "../src/define-tool.js";
import { ConfigurationError } from "../src/errors.js";
import {
  type BackgroundJobRecord,
  type BackgroundJobStore,
  createInMemoryBackgroundJobStore,
  InMemorySessionStore,
} from "../src/index.js";
import { startScriptedModelServer } from "../src/testing/index.js";
import type { AgentOptions, CustomTool } from "../src/types/agent.js";
import { createTempWorkspace, type TempWorkspace } from "./helpers/temp-workspace.js";

/*
 * getloopscale/loopzero-sdk#215: a tool or a subagent marked `background` returns a job id at once,
 * runs on its own, and wakes the agent with a follow-up turn when it ends. Driven through
 * `Agent.create` against the scripted model server, so the real agent loop runs.
 */

let workspace: TempWorkspace;
const cleanups: Array<() => Promise<void>> = [];

beforeEach(async () => {
  workspace = await createTempWorkspace();
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await workspace.cleanup();
});

/** A promise the test resolves by hand, so a job ends exactly when the test says. */
function gate<T>(): { promise: Promise<T>; open(value: T): void } {
  let open: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

function waitingTool(name: string, ends: Promise<string>, extra: Partial<CustomTool> = {}) {
  return {
    ...Tool.create({
      name,
      description: `${name} runs for a while`,
      inputSchema: z.object({}),
      handler: () => ends,
    }),
    ...extra,
  } satisfies CustomTool;
}

type Steps = Parameters<typeof startScriptedModelServer>[0]["steps"];

async function setup(steps: Steps, options: Partial<AgentOptions>) {
  const server = await startScriptedModelServer({ steps });
  const store = (options.backgroundJobs?.store ??
    createInMemoryBackgroundJobStore()) as BackgroundJobStore;
  const base = {
    apiKey: "local",
    model: server.model,
    local: { cwd: workspace.cwd },
    ...options,
    backgroundJobs: { ...options.backgroundJobs, store },
  } satisfies AgentOptions;
  const agent = await Agent.create(base);
  cleanups.push(async () => {
    await agent.dispose();
    await server.close();
  });
  return { agent, server, store, base };
}

/** Every text the model received in user messages of one request, joined. */
function userText(request: {
  messages: ReadonlyArray<{ role: string; content: unknown }>;
}): string {
  return request.messages
    .filter((m) => m.role === "user")
    .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
    .join("\n");
}

function toolResultText(
  request: { messages: ReadonlyArray<{ role: string; content: unknown }> },
  toolUseId: string,
): string {
  for (const message of request.messages) {
    const callId = (message as { tool_call_id?: string }).tool_call_id;
    if (message.role === "tool" && callId === toolUseId) return String(message.content);
  }
  throw new Error(`no tool result for ${toolUseId}`);
}

function declaredToolNames(request: { tools?: unknown }): string[] {
  const tools = (request.tools ?? []) as Array<{ function?: { name?: string } }>;
  return tools.map((tool) => tool.function?.name ?? "");
}

const JOB_ID = /job [a-z0-9-]{8,}/;

describe("a background tool", () => {
  it("answers the call with a job id before a 2 s job ends", async () => {
    const twoSeconds = new Promise<string>((r) => setTimeout(() => r("video.mp4 rendered"), 2_000));
    const toolTimes: number[] = [];
    const { agent, server, store } = await setup(
      [
        { toolCalls: [{ name: "render", input: {}, id: "c1" }] },
        { text: "Rendering started, I will tell you when it is done." },
      ],
      {
        tools: [waitingTool("render", twoSeconds, { background: true })],
        onToolStart: () => {
          toolTimes.push(Date.now());
        },
        onToolEnd: () => {
          toolTimes.push(Date.now());
        },
      },
    );

    const started = Date.now();
    const result = await (await agent.send("render the video")).wait();
    const elapsed = Date.now() - started;
    const [job] = await store.list(agent.agentId);

    expect(result.status).toBe("finished");
    expect(result.result).toBe("Rendering started, I will tell you when it is done.");
    // Two loopback model calls and the job record: far below the 2 s the job takes.
    expect(elapsed).toBeLessThan(1_000);
    expect(job?.state).toBe("running");
    // The call itself: from the tool starting to the job id coming back.
    expect(toolTimes).toHaveLength(2);
    expect(toolTimes[1]! - toolTimes[0]!).toBeLessThan(200);
    expect(toolResultText(server.requests[1]!, "c1")).toMatch(JOB_ID);
  });

  it("wakes the agent with a task-notification turn carrying the result", async () => {
    const ends = gate<string>();
    const sessions = new InMemorySessionStore();
    const { agent, server } = await setup(
      [
        { toolCalls: [{ name: "render", input: {}, id: "c1" }] },
        { text: "Started." },
        { text: "The video is ready: video.mp4." },
      ],
      {
        tools: [waitingTool("render", ends.promise, { background: true })],
        local: { cwd: workspace.cwd, sessionStore: sessions },
      },
    );

    const run = await agent.send("render the video", { untilIdle: true });
    setTimeout(() => ends.open("video.mp4 rendered"), 50);
    await run.wait();

    expect(server.requests).toHaveLength(3);
    const notification = userText(server.requests[2]!);
    expect(notification).toContain("video.mp4 rendered");
    expect(notification).toMatch(/\[background job [a-z0-9-]+ finished\]/);
    const records = await sessions.readRecords(agent.agentId);
    const index = records.findIndex(
      (r) => r.type === "user" && r.origin?.kind === "task-notification",
    );
    expect(index).toBeGreaterThan(-1);
    expect(records[index + 1]?.type).toBe("assistant");
  });

  it("delivers two jobs that end during a turn as two follow-up turns, in order of completion", async () => {
    const first = gate<string>();
    const second = gate<string>();
    const turnGate = gate<string>();
    const { agent, server } = await setup(
      [
        {
          toolCalls: [
            { name: "slow_a", input: {}, id: "a" },
            { name: "slow_b", input: {}, id: "b" },
          ],
        },
        { toolCalls: [{ name: "hold", input: {}, id: "h" }] },
        { text: "turn done" },
        { text: "b noted" },
        { text: "a noted" },
      ],
      {
        tools: [
          waitingTool("slow_a", first.promise, { background: true }),
          waitingTool("slow_b", second.promise, { background: true }),
          waitingTool("hold", turnGate.promise),
        ],
      },
    );

    const run = await agent.send("start both", { untilIdle: true });
    // Both jobs end while `hold` keeps the turn running, b before a.
    setTimeout(() => {
      second.open("B result");
      setTimeout(() => {
        first.open("A result");
        setTimeout(() => turnGate.open("held"), 50);
      }, 50);
    }, 50);
    await run.wait();

    expect(server.requests).toHaveLength(5);
    expect(userText(server.requests[3]!)).toContain("B result");
    expect(userText(server.requests[4]!)).toContain("A result");
  });

  it("is cancelled by background_job_cancel, and the notification says so", async () => {
    const never = new Promise<string>(() => undefined);
    // Filled once the first call returns the job id; the server reads the step when it is asked.
    const cancelInput: Record<string, unknown> = {};
    const { agent, server, store } = await setup(
      [
        { toolCalls: [{ name: "crawl", input: {}, id: "c1" }] },
        { text: "Crawling." },
        // The second send: the model cancels the job by the id the first call returned.
        {
          toolCalls: [{ name: "background_job_cancel", input: cancelInput, id: "x" }],
        },
        { text: "Cancelled it." },
        { text: "Noted the cancellation." },
      ],
      { tools: [waitingTool("crawl", never, { background: true })] },
    );
    await (await agent.send("crawl the site")).wait();
    const [job] = await store.list(agent.agentId);
    const jobId = job!.jobId;
    cancelInput.jobId = jobId;
    await (await agent.send("stop it", { untilIdle: true })).wait();

    expect(declaredToolNames(server.requests[0]!)).toEqual(
      expect.arrayContaining(["background_jobs", "background_job_result", "background_job_cancel"]),
    );
    expect(toolResultText(server.requests[3]!, "x")).toBe(`Cancelled background job ${jobId}.`);
    expect((await store.get(agent.agentId, jobId))?.state).toBe("cancelled");
    expect(userText(server.requests[4]!)).toMatch(/\[background job [a-z0-9-]+ cancelled\]/);
  });
});

describe("a background subagent", () => {
  it("returns a job id at once, like a background tool", async () => {
    const { agent, server } = await setup(
      [
        { toolCalls: [{ name: "researcher", input: { input: "find it" }, id: "c1" }] },
        { text: "Research started." },
        // The child's own turn, then the parent's notification turn.
        { text: "found it" },
        { text: "The researcher found it." },
      ],
      {
        agents: {
          researcher: { description: "Researches", prompt: "Research.", background: true },
        },
      },
    );

    await (await agent.send("research", { untilIdle: true })).wait();

    expect(toolResultText(server.requests[1]!, "c1")).toMatch(JOB_ID);
    expect(userText(server.requests[3]!)).toContain("found it");
  });
});

describe("a tool without background", () => {
  it("still holds the turn until it returns", async () => {
    const ends = gate<string>();
    const { agent, server } = await setup(
      [{ toolCalls: [{ name: "render", input: {}, id: "c1" }] }, { text: "Done." }],
      { tools: [waitingTool("render", ends.promise)] },
    );

    const run = await agent.send("render");
    setTimeout(() => ends.open("video.mp4 rendered"), 100);
    await run.wait();

    expect(toolResultText(server.requests[1]!, "c1")).toBe("video.mp4 rendered");
  });
});

describe("opening an agent with jobs left by another process", () => {
  /**
   * A finished session whose store holds one job. A local `Agent.resume` keeps the model the
   * agent was created with, so `later` scripts what the resumed agent is answered.
   */
  async function seed(record: Partial<BackgroundJobRecord>, later: Steps = []) {
    const store = createInMemoryBackgroundJobStore();
    const first = await setup([{ text: "hello" }, ...later], { backgroundJobs: { store } });
    await (await first.agent.send("hi")).wait();
    await first.agent.dispose();
    const base: BackgroundJobRecord = {
      jobId: "job-left-behind",
      agentId: first.agent.agentId,
      toolUseId: "c9",
      toolName: "render",
      state: "running",
      owner: "another-process",
      startedAt: Date.now() - 120_000,
      heartbeatAt: Date.now() - 120_000,
      ...record,
    };
    await store.put(base);
    return { store, agentId: first.agent.agentId, options: first.base, server: first.server };
  }

  it("reports a job whose process died as failed with background_job_interrupted", async () => {
    const { store, agentId, options, server } = await seed({}, [{ text: "The render was lost." }]);

    const agent = await Agent.resume(agentId, options);
    cleanups.push(() => agent.dispose());
    const settled = await agent.settleBackgroundJobs();

    expect(settled.interrupted).toEqual(["job-left-behind"]);
    expect(settled.delivered).toEqual(["job-left-behind"]);
    expect((await store.get(agentId, "job-left-behind"))?.error?.code).toBe(
      "background_job_interrupted",
    );
    expect(userText(server.requests[1]!)).toContain("background_job_interrupted");
  });

  it("delivers a job that ended undelivered once, however often it is settled", async () => {
    const { store, agentId, options, server } = await seed(
      { state: "finished", result: "video.mp4 rendered", endedAt: Date.now() - 60_000 },
      [{ text: "Got the video." }],
    );

    const agent = await Agent.resume(agentId, options);
    cleanups.push(() => agent.dispose());
    const [a, b] = await Promise.all([agent.settleBackgroundJobs(), agent.settleBackgroundJobs()]);
    const again = await agent.settleBackgroundJobs();

    expect([...a.delivered, ...b.delivered, ...again.delivered]).toEqual(["job-left-behind"]);
    expect(server.requests).toHaveLength(2);
    expect((await store.get(agentId, "job-left-behind"))?.deliveredAt).toBeTypeOf("number");
  });

  it("leaves a running job with a fresh heartbeat alone", async () => {
    const { store, agentId, options, server } = await seed({ heartbeatAt: Date.now() });

    const agent = await Agent.resume(agentId, options);
    cleanups.push(() => agent.dispose());
    const settled = await agent.settleBackgroundJobs();

    expect(settled.interrupted).toEqual([]);
    expect(server.requests).toHaveLength(1);
    expect((await store.get(agentId, "job-left-behind"))?.state).toBe("running");
  });
});

describe("invalid background settings", () => {
  it("rejects a tool that is both background and endsRun", async () => {
    const server = await startScriptedModelServer({ steps: [] });
    cleanups.push(() => server.close());
    await expect(
      Agent.create({
        apiKey: "local",
        model: server.model,
        local: { cwd: workspace.cwd },
        tools: [waitingTool("submit", Promise.resolve("x"), { background: true, endsRun: true })],
      }),
    ).rejects.toMatchObject({ name: ConfigurationError.name, code: "background_tool_ends_run" });
  });

  it("rejects a staleMs no larger than heartbeatMs", async () => {
    const server = await startScriptedModelServer({ steps: [] });
    cleanups.push(() => server.close());
    await expect(
      Agent.create({
        apiKey: "local",
        model: server.model,
        local: { cwd: workspace.cwd },
        backgroundJobs: { heartbeatMs: 1_000, staleMs: 1_000 },
      }),
    ).rejects.toMatchObject({ name: ConfigurationError.name, code: "invalid_background_jobs" });
  });

  it("rejects a custom tool named like a job tool next to a background tool", async () => {
    const server = await startScriptedModelServer({ steps: [] });
    cleanups.push(() => server.close());
    await expect(
      Agent.create({
        apiKey: "local",
        model: server.model,
        local: { cwd: workspace.cwd },
        tools: [
          waitingTool("render", Promise.resolve("x"), { background: true }),
          waitingTool("background_jobs", Promise.resolve("mine")),
        ],
      }),
    ).rejects.toMatchObject({ name: ConfigurationError.name, code: "background_tool_name_taken" });
  });
});
