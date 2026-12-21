/**
 * A subagent whose own tool call waits for a person's approval must not lose that approval.
 *
 * Before: the child run ended `deferred`, the subagent tool read `result.result` (unset on a
 * deferred run) and handed the parent the text "(no response)". The parent model answered on that
 * text, the parent run finished, and the pending approval was gone. Now the parent run ends
 * `deferred` on its subagent call, the payload names the child's pending calls, and resuming the
 * parent with the child's decisions continues the child where it stopped, also after a restart.
 *
 * Hermetic: one local chat-completions endpoint plays both models, told apart by the child's
 * system prompt.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SubAgent, type SubAgentSuspension } from "../../src/a2a/index.js";
import { Agent, type AgentOptions, PermissionEngine, PermissionPlugin } from "../../src/index.js";
import { invalidateSessionCache } from "../../src/internal/session/session-cache.js";
import { useTempCwd } from "../helpers/temp-workspace.js";

useTempCwd("loopzero-subagent-deferred-");

const KEY = "sk-or-stub-0000000000";
const CHILD_PROMPT = "You are the helper child.";
const GRANDCHILD_PROMPT = "You are the inner grandchild.";
const sse = (payload: unknown): string => `data: ${JSON.stringify(payload)}\n\n`;

type Body = { messages: Array<{ role: string; content?: unknown; tool_call_id?: string }> };

function callFrames(id: string, name: string, args: Record<string, unknown>): string[] {
  const call = {
    index: 0,
    id,
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  };
  return [
    sse({ choices: [{ index: 0, delta: { tool_calls: [call] }, finish_reason: null }] }),
    sse({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }),
  ];
}

function textFrames(content: string): string[] {
  return [
    sse({ choices: [{ index: 0, delta: { content }, finish_reason: null }] }),
    sse({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
  ];
}

/**
 * The innermost agent asks for `risky` until a tool result arrives; each agent above it delegates,
 * then answers. With `nested`, the child delegates to a grandchild instead of calling `risky`.
 */
function replyFrames(body: Body, nested: boolean): string[] {
  const text = JSON.stringify(body.messages);
  const last = body.messages[body.messages.length - 1];
  if (text.includes(GRANDCHILD_PROMPT)) {
    return last?.role === "tool"
      ? textFrames("grandchild done")
      : callFrames("call_risky", "risky", {});
  }
  if (text.includes(CHILD_PROMPT)) {
    if (last?.role === "tool") return textFrames(`child saw: ${JSON.stringify(last.content)}`);
    return nested
      ? callFrames("call_inner", "inner", { input: "do it deeper" })
      : callFrames("call_risky", "risky", {});
  }
  if (last?.role === "tool") return textFrames(`parent saw: ${JSON.stringify(last.content)}`);
  return callFrames("call_helper", "helper", { input: "do the risky thing" });
}

describe("a subagent whose tool call is deferred", () => {
  let server: Server;
  let home: string;
  let ran: string[];
  let nested = false;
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
        for (const frame of replyFrames(JSON.parse(raw) as Body, nested)) res.write(frame);
        res.end("data: [DONE]\n\n");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const addr = server.address();
    if (typeof addr !== "object" || addr === null) throw new Error("bind failed");
    process.env.OPENROUTER_API_KEY = KEY;
    process.env.OPENROUTER_API_BASE_URL = `http://127.0.0.1:${String(addr.port)}`;
    home = await mkdtemp(join(tmpdir(), "loopzero-subagent-deferred-home-"));
    process.env.LOOPZERO_HOME = home;
    ran = [];
    nested = false;
  });

  afterEach(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.OPENROUTER_API_BASE_URL;
    if (previousHome === undefined) delete process.env.LOOPZERO_HOME;
    else process.env.LOOPZERO_HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  });

  function create(agentId: string, resume = false) {
    const risky = {
      name: "risky",
      description: "risky",
      inputSchema: { type: "object" },
      handler: () => {
        ran.push("risky");
        return "risky ran";
      },
    };
    const engine = new PermissionEngine([
      { tool: "risky", action: "ask" },
      { tool: "helper", action: "allow" },
      { tool: "inner", action: "allow" },
    ]);
    const options: Partial<AgentOptions> = {
      apiKey: KEY,
      model: { id: "stub/model" },
      providers: { routes: [{ capability: "chat", provider: "openrouter" }] },
      local: { cwd: process.cwd() },
      tools: [
        SubAgent.create({
          name: "helper",
          description: "delegates risky work",
          instructions: CHILD_PROMPT,
          tools: nested
            ? [
                SubAgent.create({
                  name: "inner",
                  description: "does the risky work",
                  instructions: GRANDCHILD_PROMPT,
                  tools: [risky],
                }),
              ]
            : [risky],
        }),
      ],
      plugins: [
        PermissionPlugin.create(engine, {
          canUseTool: () => ({ behavior: "defer", reason: "ask a person" }),
        }),
      ],
    };
    return resume
      ? Agent.resume(agentId, options)
      : Agent.create({ agentId, ...options } as AgentOptions);
  }

  const newId = (): string => `subagent-deferred-${String(++counter)}`;

  it("ends the parent run deferred on its subagent call instead of answering (no response)", async () => {
    const parent = await create(newId());
    try {
      const paused = await (await parent.send("go")).wait();

      expect(paused.status).toBe("deferred");
      expect(paused.deferredToolCalls?.map((c) => c.toolName)).toEqual(["helper"]);
      const suspension = paused.deferredToolCalls?.[0]?.suspended?.payload as SubAgentSuspension;
      expect(suspension.kind).toBe("subagent_deferred_tool_calls");
      expect(suspension.subagent).toBe("helper");
      expect(suspension.deferredToolCalls.map((c) => c.toolName)).toEqual(["risky"]);
      expect(ran).toEqual([]);
    } finally {
      await parent.dispose();
    }
  });

  it("runs the child's approved call when the parent resumes after a restart", async () => {
    const id = newId();
    const first = await create(id);
    const paused = await (await first.send("go")).wait();
    await first.dispose();
    invalidateSessionCache(process.cwd(), id);
    const parentCall = paused.deferredToolCalls?.[0];
    const suspension = parentCall?.suspended?.payload as SubAgentSuspension;
    const restarted = await create(id, true);
    try {
      const result = await (
        await restarted.send("", {
          toolDecisions: [
            {
              toolUseId: parentCall?.toolUseId ?? "",
              behavior: "allow",
              resumeData: {
                toolDecisions: suspension.deferredToolCalls.map((c) => ({
                  toolUseId: c.toolUseId,
                  behavior: "allow" as const,
                })),
              },
            },
          ],
        })
      ).wait();

      expect(result.status).toBe("finished");
      expect(ran).toEqual(["risky"]);
      expect(result.result).toContain("risky ran");
    } finally {
      await restarted.dispose();
    }
  });

  it("answers the subagent call with the denial when the child's call is denied", async () => {
    const id = newId();
    const parent = await create(id);
    try {
      const paused = await (await parent.send("go")).wait();
      const parentCall = paused.deferredToolCalls?.[0];
      const suspension = parentCall?.suspended?.payload as SubAgentSuspension;

      const result = await (
        await parent.send("", {
          toolDecisions: [
            {
              toolUseId: parentCall?.toolUseId ?? "",
              behavior: "allow",
              resumeData: {
                toolDecisions: suspension.deferredToolCalls.map((c) => ({
                  toolUseId: c.toolUseId,
                  behavior: "deny" as const,
                  message: "not today",
                })),
              },
            },
          ],
        })
      ).wait();

      expect(result.status).toBe("finished");
      expect(ran).toEqual([]);
    } finally {
      await parent.dispose();
    }
  });

  it("carries a decision through two levels of subagents to the grandchild's call", async () => {
    nested = true;
    const id = newId();
    const first = await create(id);
    const paused = await (await first.send("go")).wait();
    await first.dispose();
    invalidateSessionCache(process.cwd(), id);
    const outer = paused.deferredToolCalls?.[0];
    const childLevel = outer?.suspended?.payload as SubAgentSuspension;
    const innerCall = childLevel.deferredToolCalls[0];
    const grandchildLevel = innerCall?.suspended?.payload as SubAgentSuspension;
    const restarted = await create(id, true);
    try {
      expect(childLevel.subagent).toBe("helper");
      expect(grandchildLevel.subagent).toBe("inner");
      expect(grandchildLevel.deferredToolCalls.map((c) => c.toolName)).toEqual(["risky"]);

      const result = await (
        await restarted.send("", {
          toolDecisions: [
            {
              toolUseId: outer?.toolUseId ?? "",
              behavior: "allow",
              resumeData: {
                toolDecisions: [
                  {
                    toolUseId: innerCall?.toolUseId ?? "",
                    behavior: "allow",
                    resumeData: {
                      toolDecisions: grandchildLevel.deferredToolCalls.map((c) => ({
                        toolUseId: c.toolUseId,
                        behavior: "allow" as const,
                      })),
                    },
                  },
                ],
              },
            },
          ],
        })
      ).wait();

      expect(result.status).toBe("finished");
      expect(ran).toEqual(["risky"]);
      expect(result.result).toContain("grandchild done");
    } finally {
      await restarted.dispose();
    }
  });
});
