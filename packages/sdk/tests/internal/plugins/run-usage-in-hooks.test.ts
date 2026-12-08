/**
 * `post_assistant_reply` and `on_session_end` carry the run's usage and cost.
 *
 * An app records what its own `agent.send` calls cost from `RunResult`, but a run the framework
 * starts for it (an agent served on a route) only reaches app code through hooks, and no hook
 * carried usage (getloopscale/loopzero#25). Driven through `Agent` against a scripted model server,
 * whose every turn reports one prompt token and one completion token.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  Agent,
  type Plugin,
  type PostAssistantReplyContext,
  type SessionLifecycleContext,
} from "../../../src/index.js";
import { type ScriptedModelServer, startScriptedModelServer } from "../../../src/testing/index.js";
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

function recordingPlugin(seen: {
  reply?: PostAssistantReplyContext;
  end?: SessionLifecycleContext;
}): Plugin {
  return {
    name: "usage-recorder",
    version: "1.0.0",
    kind: "general",
    register: (ctx) => {
      ctx.on("post_assistant_reply", (c) => {
        seen.reply = c;
      });
      ctx.on("on_session_end", (c) => {
        seen.end = c;
      });
    },
  };
}

describe("hooks that end a run carry its usage", () => {
  it("gives post_assistant_reply and on_session_end the usage and cost the run result reports", async () => {
    const server = await startScriptedModelServer({
      steps: [{ toolCalls: [{ name: "echo", input: { v: "a" } }] }, { text: "done" }],
    });
    servers.push(server);
    const seen: { reply?: PostAssistantReplyContext; end?: SessionLifecycleContext } = {};
    const agent = await Agent.create({
      apiKey: "local",
      model: server.model,
      local: { cwd: process.cwd() },
      plugins: [recordingPlugin(seen)],
      tools: [
        {
          name: "echo",
          description: "Echo the input.",
          inputSchema: { type: "object", properties: { v: { type: "string" } } },
          handler: (input) => String(input.v),
        },
      ],
    });
    try {
      const result = await (await agent.send("hi")).wait();
      expect(result.status).toBe("finished");
      // Two model turns of 1 + 1 tokens each.
      expect(result.usage).toMatchObject({ inputTokens: 2, outputTokens: 2 });

      await vi.waitFor(() => expect(seen.reply).toBeDefined());
      expect(seen.reply?.usage).toEqual(result.usage);
      expect(seen.reply?.cost).toEqual(result.cost);
      expect(seen.end?.usage).toEqual(result.usage);
      expect(seen.end?.cost).toEqual(result.cost);
    } finally {
      await agent[Symbol.asyncDispose]?.();
    }
  });

  it("passes the priced cost when the model has a price in the registry", async () => {
    const server = await startScriptedModelServer({ steps: [{ text: "done" }] });
    servers.push(server);
    // A dummy key: the request goes to the scripted server's url, never to OpenAI.
    process.env.OPENAI_API_KEY = "sk-test-not-a-real-key";
    const seen: { reply?: PostAssistantReplyContext; end?: SessionLifecycleContext } = {};
    const agent = await Agent.create({
      apiKey: "local",
      // A priced model id served by the scripted server, so the run has a cost to report.
      model: { ...server.model, id: "openai/gpt-4o-mini" },
      local: { cwd: process.cwd() },
      plugins: [recordingPlugin(seen)],
    });
    try {
      const result = await (await agent.send("hi")).wait();
      expect(result.cost?.amountUsd).toBeGreaterThan(0);
      expect(() => server.assertConsumed()).not.toThrow();

      await vi.waitFor(() => expect(seen.reply).toBeDefined());
      expect(seen.reply?.cost).toEqual(result.cost);
      expect(seen.end?.cost).toEqual(result.cost);
    } finally {
      await agent[Symbol.asyncDispose]?.();
    }
  });

  it("fires post_assistant_reply once per run, however many times wait() is called", async () => {
    // Since this hook carries the cost, a second call for the same run makes an app that records
    // usage there count it twice. The SDK itself awaits the run besides the caller, so the hook
    // fired twice on every turn even when the caller awaited once (getloopscale/loopzero-sdk#12).
    const server = await startScriptedModelServer({ steps: [{ text: "done" }] });
    servers.push(server);
    const replies: PostAssistantReplyContext[] = [];
    const agent = await Agent.create({
      apiKey: "local",
      model: server.model,
      local: { cwd: process.cwd() },
      plugins: [
        {
          name: "reply-counter",
          version: "1.0.0",
          kind: "general",
          register: (ctx) => {
            ctx.on("post_assistant_reply", (c) => {
              replies.push(c);
            });
          },
        },
      ],
    });
    try {
      const run = await agent.send("hi");
      await run.wait();
      await run.wait();
      await vi.waitFor(() => expect(replies.length).toBeGreaterThan(0));
      // Let any late duplicate land before counting.
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(replies).toHaveLength(1);
    } finally {
      await agent[Symbol.asyncDispose]?.();
    }
  });
});
