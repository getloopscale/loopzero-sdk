/**
 * A custom tool marked `endsRun` ends the run on its first successful call.
 *
 * Without it a model that keeps calling a "submit the answer" tool after each `ok` runs until the
 * iteration limit, and the run rejects although the tool already holds a valid answer
 * (getloopscale/loopzero#28). The same switch exists as `tool_use_behavior: "stop_on_first_tool"`
 * in the OpenAI Agents SDK and as `return_direct` in LangChain. The tests drive the real loop
 * through `Agent` against a scripted model server, so a step the run does not consume shows up as
 * `UnconsumedModelStepsError`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Agent, ToolError } from "../../../src/index.js";
import { endRunOnTerminalTool } from "../../../src/internal/agent-loop/loop.js";
import type { LoopContext } from "../../../src/internal/agent-loop/loop-context-init.js";
import type { AgentLoopInputs } from "../../../src/internal/agent-loop/types.js";
import type { HookExecutionResult } from "../../../src/internal/runtime/hooks/hooks-executor.js";
import {
  type ScriptedModelServer,
  type ScriptedStep,
  startScriptedModelServer,
} from "../../../src/testing/index.js";
import type { CustomTool } from "../../../src/types/agent-prims.js";
import { useTempCwd } from "../../helpers/temp-workspace.js";

useTempCwd();

const servers: ScriptedModelServer[] = [];
const savedEnv: Record<string, string | undefined> = {};
const KEYS = ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "OLLAMA_HOST", "LOOPZERO_API_KEY"];

beforeEach(() => {
  for (const k of KEYS) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(async () => {
  for (const k of KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

async function start(steps: readonly ScriptedStep[]) {
  const s = await startScriptedModelServer({ steps });
  servers.push(s);
  return s;
}

function submitTool(submissions: unknown[], opts: { rejectFirst?: boolean } = {}): CustomTool {
  let calls = 0;
  return {
    name: "submit_result",
    description: "Submit the final answer.",
    inputSchema: { type: "object", properties: { answer: { type: "string" } } },
    endsRun: true,
    handler: (input) => {
      calls += 1;
      if (opts.rejectFirst === true && calls === 1) throw new ToolError("answer must not be empty");
      submissions.push(input);
      return "ok";
    },
  };
}

async function runWith(server: ScriptedModelServer, tool: CustomTool, maxIterations = 8) {
  const agent = await Agent.create({
    apiKey: "local",
    model: server.model,
    local: { cwd: process.cwd() },
    tools: [tool],
  });
  try {
    return await (await agent.send("Say hi.", { maxIterations })).wait();
  } finally {
    await agent[Symbol.asyncDispose]?.();
  }
}

describe("a custom tool marked endsRun", () => {
  it("ends the run as finished on the first successful call, with the tool result as the reply", async () => {
    const submissions: unknown[] = [];
    // One model step only: a second request would find no step and fail the run.
    const server = await start([
      { toolCalls: [{ name: "submit_result", input: { answer: "hi" } }] },
    ]);

    const result = await runWith(server, submitTool(submissions));

    expect(result.status).toBe("finished");
    expect(result.result).toBe("ok");
    expect(submissions).toEqual([{ answer: "hi" }]);
    expect(server.requests).toHaveLength(1);
    expect(() => server.assertConsumed()).not.toThrow();
  });

  it("ends the run even when the call happens on the last allowed iteration", async () => {
    const submissions: unknown[] = [];
    const server = await start([
      { toolCalls: [{ name: "submit_result", input: { answer: "hi" } }] },
    ]);

    const result = await runWith(server, submitTool(submissions), 1);

    expect(result.status).toBe("finished");
    expect(result.stoppedAtIterationLimit).not.toBe(true);
  });

  it("keeps the run going after a failed call, so the model can submit again", async () => {
    const submissions: unknown[] = [];
    const server = await start([
      { toolCalls: [{ name: "submit_result", input: { answer: "" } }] },
      { toolCalls: [{ name: "submit_result", input: { answer: "hi" } }] },
    ]);

    const result = await runWith(server, submitTool(submissions, { rejectFirst: true }));

    expect(result.status).toBe("finished");
    expect(submissions).toEqual([{ answer: "hi" }]);
    expect(server.requests).toHaveLength(2);
    expect(JSON.stringify(server.requests[1]?.messages)).toContain("answer must not be empty");
  });

  it("does not end the run when the tool is not marked", async () => {
    const submissions: unknown[] = [];
    const server = await start([
      { toolCalls: [{ name: "submit_result", input: { answer: "hi" } }] },
      { text: "done" },
    ]);
    const { endsRun: _unused, ...plain } = submitTool(submissions);

    const result = await runWith(server, plain);

    expect(result.status).toBe("finished");
    expect(result.result).toBe("done");
    expect(server.requests).toHaveLength(2);
  });
});

// The stop hook is driven by a fake `hooks.run`, as in stop-hook-reflection.test.ts: the terminal
// finish must consult it like the clean finish of a text reply does.
describe("endRunOnTerminalTool and the stop hook", () => {
  type RunFn = (payload: { event: string }) => Promise<HookExecutionResult>;
  const inputsWith = (run: RunFn) =>
    ({ agentId: "a", runId: "r", hooks: { run } }) as unknown as AgentLoopInputs;
  const freshCtx = () =>
    ({
      messages: [],
      finalText: "",
      finalStatus: "running",
      stopFeedbackAttempts: 0,
    }) as unknown as LoopContext;
  const outcome = (...ds: Array<{ decision: string; feedback?: string }>) =>
    ({ decisions: ds, blocked: false }) as unknown as HookExecutionResult;

  it("fires the stop hook and finishes with the tool reply", async () => {
    const run = vi.fn<RunFn>(async () => outcome({ decision: "allow" }));
    const ctx = freshCtx();

    expect(await endRunOnTerminalTool(inputsWith(run), ctx, "ok")).toBe("done");
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ event: "stop" }));
    expect(ctx.finalStatus).toBe("finished");
    expect(ctx.finalText).toBe("ok");
  });

  it("lets stop hook feedback re-prompt the model instead of finishing", async () => {
    const run = vi.fn<RunFn>(async () => outcome({ decision: "feedback", feedback: "check it" }));
    const ctx = freshCtx();

    expect(await endRunOnTerminalTool(inputsWith(run), ctx, "ok")).toBe("continue");
    expect(ctx.finalStatus).toBe("running");
    expect(JSON.stringify(ctx.messages.at(-1))).toContain("check it");
  });
});
