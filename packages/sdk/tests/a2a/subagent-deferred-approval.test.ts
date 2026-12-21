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

import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { SubAgent, type SubAgentSuspension } from "../../src/a2a/index.js";
import {
  Agent,
  type AgentOptions,
  type CustomTool,
  PermissionEngine,
  PermissionPlugin,
  type RunResult,
} from "../../src/index.js";
import { withInheritedSubAgentCredentials } from "../../src/internal/concurrency/subagent-credentials.js";
import { invalidateSessionCache } from "../../src/internal/session/session-cache.js";
import { useTempCwd } from "../helpers/temp-workspace.js";

useTempCwd("loopzero-subagent-deferred-");

const KEY = "sk-or-stub-0000000000";
const CHILD_PROMPT = "You are the helper child.";
const GRANDCHILD_PROMPT = "You are the inner grandchild.";
/** The name the parent's model calls the child by; a test may rename it. */
const PARENT_TOOL = { name: "helper" };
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
 * How the child behaves: `single` calls `risky` once, `twice` calls it again after the first
 * result, and `nested` delegates to a grandchild that calls `risky`. In `suspend`, `risky` needs no
 * approval: it pauses its own call and asks for a date.
 */
type ChildMode = "single" | "twice" | "nested" | "loop" | "secret" | "suspend";

/** A value the redactor masks (a GitHub token shape). */
const SECRET = `ghp_${"a1B2c3D4e5".repeat(3)}abcdef`;

/**
 * The innermost agent asks for `risky` until a tool result arrives; each agent above it delegates,
 * then answers. Call ids are fixed, so every turn repeats them, as some providers do.
 */
function replyFrames(body: Body, mode: ChildMode): string[] {
  const text = JSON.stringify(body.messages);
  const last = body.messages[body.messages.length - 1];
  if (text.includes(GRANDCHILD_PROMPT)) {
    return last?.role === "tool"
      ? textFrames("grandchild done")
      : callFrames("call_risky", "risky", {});
  }
  if (text.includes(CHILD_PROMPT)) return childFrames(body, mode);
  if (last?.role === "tool") return textFrames(`parent saw: ${JSON.stringify(last.content)}`);
  return callFrames("call_helper", PARENT_TOOL.name, { input: "do the risky thing" });
}

/** The child's turn: one or two `risky` calls, or a delegation to the grandchild, then its answer. */
function childFrames(body: Body, mode: ChildMode): string[] {
  const last = body.messages[body.messages.length - 1];
  const toolResults = body.messages.filter((m) => m.role === "tool").length;
  if (mode === "twice" && toolResults === 1) {
    return callFrames("call_risky_again", "risky", { round: 2 });
  }
  if (mode === "loop" && toolResults >= 1) {
    return callFrames(`call_noop_${String(toolResults)}`, "noop", {});
  }
  if (mode === "secret" && toolResults === 0) {
    return callFrames("call_risky", "risky", { token: SECRET });
  }
  if (last?.role === "tool") return textFrames(`child saw: ${JSON.stringify(last.content)}`);
  return mode === "nested"
    ? callFrames("call_inner", "inner", { input: "do it deeper" })
    : callFrames("call_risky", "risky", {});
}

describe("a subagent whose tool call is deferred", () => {
  let server: Server;
  let home: string;
  let ran: string[];
  let hooks: string[];
  let mode: ChildMode = "single";
  let childName = "helper";
  let childMaxSteps: number | undefined;
  let childRequests = 0;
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
        const body = JSON.parse(raw) as Body;
        if (JSON.stringify(body.messages).includes(CHILD_PROMPT)) childRequests += 1;
        for (const frame of replyFrames(body, mode)) res.write(frame);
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
    PARENT_TOOL.name = "helper";
    hooks = [];
    mode = "single";
    childName = "helper";
    childMaxSteps = undefined;
    childRequests = 0;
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
    const risky: CustomTool = {
      name: "risky",
      description: "risky",
      inputSchema: { type: "object" },
      ...(mode === "suspend"
        ? { resumeSchema: z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }) }
        : {}),
      handler: (_input, ctx) => {
        if (mode === "suspend" && ctx?.resumeData === undefined) {
          return ctx?.suspend?.({ question: "which date?" }) ?? "cannot pause";
        }
        ran.push("risky");
        return "risky ran";
      },
    };
    const engine = new PermissionEngine([
      { tool: "risky", action: mode === "suspend" ? "allow" : "ask" },
      { tool: childName, action: "allow" },
      { tool: "inner", action: "allow" },
      { tool: "noop", action: "allow" },
    ]);
    const options: Partial<AgentOptions> = {
      apiKey: KEY,
      model: { id: "stub/model" },
      providers: { routes: [{ capability: "chat", provider: "openrouter" }] },
      local: { cwd: process.cwd() },
      tools: [
        SubAgent.create({
          name: childName,
          description: "delegates risky work",
          instructions: CHILD_PROMPT,
          onDelegationStart: () => {
            hooks.push("start");
            return childMaxSteps !== undefined ? { modifiedMaxSteps: childMaxSteps } : undefined;
          },
          onDelegationComplete: () => {
            hooks.push("complete");
          },
          tools:
            mode === "nested"
              ? [
                  SubAgent.create({
                    name: "inner",
                    description: "does the risky work",
                    instructions: GRANDCHILD_PROMPT,
                    tools: [risky],
                  }),
                ]
              : [
                  risky,
                  {
                    name: "noop",
                    description: "noop",
                    inputSchema: { type: "object" },
                    handler: () => "noop ran",
                  },
                ],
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
      expect(suspension.childSessionId).toContain(".sub.helper.");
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

  it("refuses at the send a resume whose decisions do not match the child's paused calls", async () => {
    const id = newId();
    const parent = await create(id);
    try {
      const paused = await (await parent.send("go")).wait();
      const parentCall = paused.deferredToolCalls?.[0];

      const refused = parent.send("", {
        toolDecisions: [
          {
            toolUseId: parentCall?.toolUseId ?? "",
            behavior: "allow",
            resumeData: { toolDecisions: [{ toolUseId: "call_nobody", behavior: "allow" }] },
          },
        ],
      });

      await expect(refused).rejects.toMatchObject({ code: "tool_decision_unknown" });
      expect(ran).toEqual([]);
    } finally {
      await parent.dispose();
    }
  });

  it("refuses at the send resume data that the child's paused tool rejects, and keeps it paused", async () => {
    mode = "suspend";
    const id = newId();
    const parent = await create(id);
    try {
      const paused = await (await parent.send("go")).wait();
      const parentCall = paused.deferredToolCalls?.[0];
      const decide = (date: string) =>
        parent.send("", {
          toolDecisions: [
            {
              toolUseId: parentCall?.toolUseId ?? "",
              behavior: "allow",
              resumeData: {
                toolDecisions: [
                  { toolUseId: "call_risky", behavior: "allow", resumeData: { date } },
                ],
              },
            },
          ],
        });

      await expect(decide("soon")).rejects.toMatchObject({ code: "tool_resume_data_invalid" });
      const result = await (await decide("2027-01-15")).wait();

      expect(result.status).toBe("finished");
      expect(ran).toEqual(["risky"]);
    } finally {
      await parent.dispose();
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
      expect(result.result).toContain("not today");
    } finally {
      await parent.dispose();
    }
  });

  it("carries a decision through two levels of subagents to the grandchild's call", async () => {
    mode = "nested";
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

  /** The parent's decision on its one paused subagent call, carrying `childBehavior` for the child. */
  function decideChild(paused: RunResult, childBehavior: "allow" | "deny" = "allow") {
    const parentCall = paused.deferredToolCalls?.[0];
    const suspension = parentCall?.suspended?.payload as SubAgentSuspension;
    return {
      toolDecisions: [
        {
          toolUseId: parentCall?.toolUseId ?? "",
          behavior: "allow" as const,
          resumeData: {
            toolDecisions: suspension.deferredToolCalls.map((c) => ({
              toolUseId: c.toolUseId,
              behavior: childBehavior,
            })),
          },
        },
      ],
    };
  }

  it("pauses the parent again when the child asks for a second approval after the first", async () => {
    mode = "twice";
    const parent = await create(newId());
    try {
      const first = await (await parent.send("go")).wait();
      const second = await (await parent.send("", decideChild(first))).wait();
      const secondAsk = second.deferredToolCalls?.[0]?.suspended?.payload as SubAgentSuspension;
      const done = await (await parent.send("", decideChild(second))).wait();

      expect(second.status).toBe("deferred");
      expect(secondAsk.deferredToolCalls.map((c) => c.toolUseId)).toEqual(["call_risky_again"]);
      expect(done.status).toBe("finished");
      expect(ran).toEqual(["risky", "risky"]);
    } finally {
      await parent.dispose();
    }
  });

  it("delegates again in the same session when the provider repeats the call ids", async () => {
    const parent = await create(newId());
    try {
      const firstPause = await (await parent.send("go")).wait();
      await (await parent.send("", decideChild(firstPause))).wait();
      const secondPause = await (await parent.send("go again")).wait();

      const firstChild = firstPause.deferredToolCalls?.[0]?.suspended
        ?.payload as SubAgentSuspension;
      const secondChild = secondPause.deferredToolCalls?.[0]?.suspended
        ?.payload as SubAgentSuspension;
      expect(secondPause.status).toBe("deferred");
      expect(secondChild.childSessionId).not.toBe(firstChild.childSessionId);
    } finally {
      await parent.dispose();
    }
  });

  it("runs onDelegationStart once and onDelegationComplete once across a pause and its resume", async () => {
    const parent = await create(newId());
    try {
      const paused = await (await parent.send("go")).wait();
      expect(hooks).toEqual(["start"]);

      await (await parent.send("", decideChild(paused))).wait();

      expect(hooks).toEqual(["start", "complete"]);
    } finally {
      await parent.dispose();
    }
  });

  it("fails a subagent call that cannot pause its parent, naming the call it waits on", async () => {
    const helper = SubAgent.create({
      name: "helper",
      description: "delegates",
      instructions: CHILD_PROMPT,
      model: "stub/model",
      tools: [
        {
          name: "risky",
          description: "risky",
          inputSchema: { type: "object" },
          handler: (_input, ctx) => ctx?.suspend?.({ question: "go?" }) ?? "ran",
        },
      ],
    });

    // A call made outside a run that can pause, with the credentials a parent run would hand down.
    const err = await withInheritedSubAgentCredentials(
      { apiKey: KEY, model: { id: "stub/model" } },
      async () => helper.handler({ input: "go" }, {}),
    ).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain(
      'subagent "helper" is waiting for a decision on risky, and this call cannot pause',
    );
  });

  it("reopens the child of a subagent whose name the redactor would mask", async () => {
    childName = "desk-researcher";
    PARENT_TOOL.name = "desk-researcher";
    const id = newId();
    const first = await create(id);
    const paused = await (await first.send("go")).wait();
    await first.dispose();
    invalidateSessionCache(process.cwd(), id);
    const restarted = await create(id, true);
    try {
      const result = await (await restarted.send("", decideChild(paused))).wait();

      expect(result.status).toBe("finished");
      expect(ran).toEqual(["risky"]);
    } finally {
      await restarted.dispose();
    }
  });

  it("keeps the step cap onDelegationStart set when the delegation resumes", async () => {
    mode = "loop";
    childMaxSteps = 1;
    const parent = await create(newId());
    try {
      const paused = await (await parent.send("go")).wait();
      const before = childRequests;
      await (await parent.send("", decideChild(paused))).wait();

      expect(
        (paused.deferredToolCalls?.[0]?.suspended?.payload as SubAgentSuspension).maxSteps,
      ).toBe(1);
      expect(childRequests - before).toBeLessThanOrEqual(2);
    } finally {
      await parent.dispose();
    }
  });

  it("masks secrets in the child inputs it lists and stores", async () => {
    mode = "secret";
    const parent = await create(newId());
    let listed: unknown;
    try {
      const paused = await (await parent.send("go")).wait();
      listed = (paused.deferredToolCalls?.[0]?.suspended?.payload as SubAgentSuspension)
        .deferredToolCalls[0]?.input;
    } finally {
      await parent.dispose();
    }

    const stored = [...(await filesUnder(home)), ...(await filesUnder(process.cwd()))];
    const texts = await Promise.all(stored.map((f) => readFile(f, "utf8")));
    expect(JSON.stringify(listed)).not.toContain(SECRET);
    expect(texts.some((s) => s.includes("subagent_deferred_tool_calls"))).toBe(true);
    expect(texts.some((s) => s.includes(SECRET))).toBe(false);
  });
});

/** Every file below `dir`. */
async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries.filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
}
