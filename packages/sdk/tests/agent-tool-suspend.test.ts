/**
 * `ctx.suspend(payload)`: a tool pauses its own call, the run ends `deferred` with the payload, and a
 * decision with `resumeData` runs the tool again, also after a process restart.
 *
 * Hermetic: a local chat-completions endpoint asks for `pick_date`, then answers once a tool result
 * arrives, echoing it.
 */

import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  Agent,
  type AgentOptions,
  ConfigurationError,
  type CustomTool,
  type RunEvent,
  type RunResult,
} from "../src/index.js";
import { invalidateSessionCache } from "../src/internal/session/session-cache.js";
import { useTempCwd } from "./helpers/temp-workspace.js";

useTempCwd("loopzero-tool-suspend-");

const KEY = "sk-or-stub-0000000000";
const sse = (payload: unknown): string => `data: ${JSON.stringify(payload)}\n\n`;

type Body = { messages: Array<{ role: string; content?: unknown; tool_call_id?: string }> };

function replyFrames(body: Body): string[] {
  const last = body.messages[body.messages.length - 1];
  if (last?.role === "tool") {
    const content = `model saw: ${JSON.stringify(last.content)}`;
    return [
      sse({ choices: [{ index: 0, delta: { content }, finish_reason: null }] }),
      sse({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
    ];
  }
  const call = {
    index: 0,
    id: "call_pick",
    type: "function",
    function: { name: "pick_date", arguments: JSON.stringify({ event: "launch" }) },
  };
  return [
    sse({ choices: [{ index: 0, delta: { tool_calls: [call] }, finish_reason: null }] }),
    sse({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }),
  ];
}

describe("a tool that suspends its own call", () => {
  let server: Server;
  let home: string;
  let seen: Array<{
    input: unknown;
    resumeData: unknown;
    toolCallId: unknown;
    suspendedPayload?: unknown;
  }>;
  let counter = 0;
  const previousHome = process.env.LOOPZERO_HOME;

  beforeEach(async () => {
    server = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => {
        raw += String(c);
      });
      req.on("end", () => {
        res.statusCode = 200;
        res.setHeader("content-type", "text/event-stream");
        for (const frame of replyFrames(JSON.parse(raw) as Body)) res.write(frame);
        res.end("data: [DONE]\n\n");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const addr = server.address();
    if (typeof addr !== "object" || addr === null) throw new Error("bind failed");
    process.env.OPENROUTER_API_KEY = KEY;
    process.env.OPENROUTER_API_BASE_URL = `http://127.0.0.1:${String(addr.port)}`;
    home = await mkdtemp(join(tmpdir(), "loopzero-tool-suspend-home-"));
    process.env.LOOPZERO_HOME = home;
    seen = [];
  });

  afterEach(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.OPENROUTER_API_BASE_URL;
    if (previousHome === undefined) delete process.env.LOOPZERO_HOME;
    else process.env.LOOPZERO_HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  });

  /**
   * Asks a person for the date the first time and uses the date a resume brings. With
   * `confirmOnResume`, the first resume asks once more to confirm the date before using it.
   */
  function pickDate(confirmOnResume = false): CustomTool {
    return {
      name: "pick_date",
      description: "Pick a date for an event",
      inputSchema: { type: "object", properties: { event: { type: "string" } } },
      resumeSchema: z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }),
      handler: (input, ctx) => {
        seen.push({
          input,
          resumeData: ctx?.resumeData,
          toolCallId: ctx?.toolCallId,
          suspendedPayload: ctx?.suspendedPayload,
        });
        if (ctx?.resumeData === undefined) {
          return ctx?.suspend?.({ question: `Which date for ${String(input.event)}?` }) ?? "";
        }
        const { date } = ctx.resumeData as { date: string };
        const asked = (ctx.suspendedPayload as { question?: string } | undefined)?.question ?? "";
        if (confirmOnResume && asked.startsWith("Which")) {
          return ctx.suspend?.({ question: `Confirm ${date}?` }) ?? "";
        }
        return `date set to ${date}`;
      },
    };
  }

  function create(agentId: string, opts: { resume?: boolean; confirmOnResume?: boolean } = {}) {
    const options: Partial<AgentOptions> = {
      apiKey: KEY,
      model: { id: "stub/model" },
      providers: { routes: [{ capability: "chat", provider: "openrouter" }] },
      local: { cwd: process.cwd() },
      tools: [pickDate(opts.confirmOnResume === true)],
    };
    return opts.resume === true
      ? Agent.resume(agentId, options)
      : Agent.create({ agentId, ...options } as AgentOptions);
  }

  const newId = (): string => `tool-suspend-${String(++counter)}`;

  async function pauseAndRestart(id: string, confirmOnResume = false) {
    const first = await create(id);
    const paused: RunResult = await (await first.send("plan the launch")).wait();
    await first.dispose();
    invalidateSessionCache(process.cwd(), id);
    return { paused, restarted: await create(id, { resume: true, confirmOnResume }) };
  }

  it("ends the run deferred with the payload the tool suspended with", async () => {
    const agent = await create(newId());
    try {
      const paused = await (await agent.send("plan the launch")).wait();

      expect(paused.status).toBe("deferred");
      expect(paused.deferredToolCalls).toHaveLength(1);
      expect(paused.deferredToolCalls?.[0]?.toolName).toBe("pick_date");
      expect(paused.deferredToolCalls?.[0]?.suspended?.payload).toEqual({
        question: "Which date for launch?",
      });
      expect(seen).toEqual([
        { input: { event: "launch" }, resumeData: undefined, toolCallId: "call_pick" },
      ]);
    } finally {
      await agent.dispose();
    }
  });

  it("runs the tool again with the resume data after a restart and the run finishes", async () => {
    const { paused, restarted } = await pauseAndRestart(newId());
    try {
      expect(paused.deferredToolCalls?.[0]?.suspended?.payload).toEqual({
        question: "Which date for launch?",
      });

      const result = await (
        await restarted.send("", {
          toolDecisions: [
            { toolUseId: "call_pick", behavior: "allow", resumeData: { date: "2027-01-15" } },
          ],
        })
      ).wait();

      expect(result.status).toBe("finished");
      expect(result.result).toContain("date set to 2027-01-15");
      expect(seen.at(-1)).toEqual({
        input: { event: "launch" },
        resumeData: { date: "2027-01-15" },
        toolCallId: "call_pick",
        suspendedPayload: { question: "Which date for launch?" },
      });
    } finally {
      await restarted.dispose();
    }
  });

  it("rejects resume data that fails the tool's resumeSchema and leaves the call waiting", async () => {
    const { restarted } = await pauseAndRestart(newId());
    try {
      const err = await restarted
        .send("", {
          toolDecisions: [
            { toolUseId: "call_pick", behavior: "allow", resumeData: { date: "soon" } },
          ],
        })
        .catch((e: unknown) => e);

      expect(err).toBeInstanceOf(ConfigurationError);
      expect((err as ConfigurationError).code).toBe("tool_resume_data_invalid");
      expect(seen).toHaveLength(1);
      const retried = await (
        await restarted.send("", {
          toolDecisions: [
            { toolUseId: "call_pick", behavior: "allow", resumeData: { date: "2027-02-01" } },
          ],
        })
      ).wait();
      expect(retried.result).toContain("date set to 2027-02-01");
    } finally {
      await restarted.dispose();
    }
  });

  it("answers a denied suspended call with an error and does not run the tool again", async () => {
    const { restarted } = await pauseAndRestart(newId());
    try {
      const result = await (
        await restarted.send("", {
          toolDecisions: [{ toolUseId: "call_pick", behavior: "deny", message: "no date yet" }],
        })
      ).wait();

      expect(result.status).toBe("finished");
      expect(result.result).toContain("no date yet");
      expect(seen).toHaveLength(1);
    } finally {
      await restarted.dispose();
    }
  });

  it("pauses the run again when a resumed call suspends again, and the next resume finishes it", async () => {
    const { restarted } = await pauseAndRestart(newId(), true);
    try {
      const again = await (
        await restarted.send("", {
          toolDecisions: [
            { toolUseId: "call_pick", behavior: "allow", resumeData: { date: "2027-03-01" } },
          ],
        })
      ).wait();
      const done = await (
        await restarted.send("", {
          toolDecisions: [
            { toolUseId: "call_pick", behavior: "allow", resumeData: { date: "2027-03-02" } },
          ],
        })
      ).wait();

      expect(again.status).toBe("deferred");
      expect(again.deferredToolCalls?.[0]?.suspended?.payload).toEqual({
        question: "Confirm 2027-03-01?",
      });
      expect(done.status).toBe("finished");
      expect(done.result).toContain("date set to 2027-03-02");
    } finally {
      await restarted.dispose();
    }
  });

  it("closes the started tool call with a suspended end on the hooks and the live stream", async () => {
    const ends: unknown[] = [];
    const completed: unknown[] = [];
    const agent = await Agent.create({
      agentId: newId(),
      apiKey: KEY,
      model: { id: "stub/model" },
      providers: { routes: [{ capability: "chat", provider: "openrouter" }] },
      local: { cwd: process.cwd() },
      tools: [pickDate()],
      onToolEnd: (e) => {
        ends.push({ result: e.result, suspended: e.suspended });
      },
    });
    try {
      await (
        await agent.send("plan the launch", {
          onDelta: ({ update }) => {
            if (update.type === "tool-call-completed") completed.push(update.suspended);
          },
        })
      ).wait();

      const suspended = { payload: { question: "Which date for launch?" } };
      expect(ends).toEqual([{ result: undefined, suspended }]);
      expect(completed).toEqual([suspended]);
    } finally {
      await agent.dispose();
    }
  });

  it("reports each resumed call on the run event stream", async () => {
    const { restarted } = await pauseAndRestart(newId());
    try {
      const events: RunEvent[] = [];
      await (
        await restarted.send("", {
          toolDecisions: [
            { toolUseId: "call_pick", behavior: "allow", resumeData: { date: "2027-04-01" } },
          ],
          onRunEvent: (e) => events.push(e),
        })
      ).wait();

      expect(events.filter((e) => e.type === "tool_resumed")).toEqual([
        {
          type: "tool_resumed",
          toolName: "pick_date",
          toolUseId: "call_pick",
          behavior: "allow",
          suspended: true,
        },
      ]);
    } finally {
      await restarted.dispose();
    }
  });

  it("redacts a secret in the suspension payload it stores", async () => {
    const secret = `ghp_${"a1B2c3D4e5".repeat(3)}abcdef`;
    const agent = await Agent.create({
      agentId: newId(),
      apiKey: KEY,
      model: { id: "stub/model" },
      providers: { routes: [{ capability: "chat", provider: "openrouter" }] },
      local: { cwd: process.cwd() },
      tools: [
        {
          name: "pick_date",
          description: "Pick a date",
          inputSchema: { type: "object" },
          handler: (_input, ctx) => ctx?.suspend?.({ marker: "stored-payload", secret }) ?? "",
        },
      ],
    });
    try {
      await (await agent.send("plan the launch")).wait();
    } finally {
      await agent.dispose();
    }

    const stored = [...(await filesUnder(home)), ...(await filesUnder(process.cwd()))];
    const texts = await Promise.all(stored.map((f) => readFile(f, "utf8")));
    expect(texts.some((s) => s.includes("stored-payload"))).toBe(true);
    expect(texts.some((s) => s.includes(secret))).toBe(false);
  });
});

/** Every file below `dir`. */
async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries.filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
}
