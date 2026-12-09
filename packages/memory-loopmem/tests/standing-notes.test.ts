/**
 * Standing notes: what an agent was told to keep (instructions, an index, what it already
 * reported) reaches every run's context from LoopMem, with no memory code in the agent.
 */
import { randomBytes } from "node:crypto";

import { Agent, type Plugin } from "loopzero-sdk";
import { type ScriptedModelServer, startScriptedModelServer } from "loopzero-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";

import { type FetchLike, LoopMemAdapter } from "../src/adapter.js";
import { loopmemStandingNotes } from "../src/index.js";

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

function note(text: string, category: string, tInvalid: string | null = null) {
  return { id: randomBytes(4).toString("hex"), text, category, tInvalid };
}

/** Runs the plugin's `pre_user_send` handler the way the agent loop does. */
async function contextFrom(plugin: Plugin): Promise<string | undefined> {
  let handler: ((c: unknown) => Promise<{ recalledContext?: string } | undefined>) | undefined;
  if (plugin.kind !== "general") throw new Error("expected a general plugin");
  await plugin.register({
    on: (hook: string, fn: never) => {
      if (hook === "pre_user_send") handler = fn;
    },
  } as never);
  if (handler === undefined) throw new Error("no pre_user_send handler");
  return (await handler({ prompt: "hi", agentId: "sdk-id", runId: "r" }))?.recalledContext;
}

describe("loopmemStandingNotes", () => {
  it("puts the current notes of each category in the run's context, under its heading", async () => {
    const urls: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      urls.push(url);
      const category = new URL(url).searchParams.get("category");
      if (category === "instructions") {
        return json({
          items: [
            note("Answer in Portuguese.", "instructions"),
            note("Answer in English.", "instructions", "2026-12-08T00:00:00.000Z"),
          ],
        });
      }
      if (category === "reported")
        return json({ items: [note("item 42: LoopZero 0.6.0", "reported")] });
      return json({ items: [] });
    };

    const context = await contextFrom(
      loopmemStandingNotes({ baseUrl: "http://mem", agentId: "compass", fetch: fetchImpl }),
    );

    expect(urls).toEqual([
      "http://mem/v1/scopes/agent/compass/memories?limit=50&category=instructions",
      "http://mem/v1/scopes/agent/compass/memories?limit=50&category=index",
      "http://mem/v1/scopes/agent/compass/memories?limit=50&category=reported",
    ]);
    expect(context).toBe(
      "## instructions\n- Answer in Portuguese.\n\n## reported\n- item 42: LoopZero 0.6.0",
    );
  });

  it("adds nothing when the agent has no notes", async () => {
    const context = await contextFrom(
      loopmemStandingNotes({
        baseUrl: "http://mem",
        agentId: "compass",
        fetch: async () => json({ items: [] }),
      }),
    );
    expect(context).toBeUndefined();
  });

  it("fails the run's context step when LoopMem refuses, rather than running without instructions", async () => {
    const plugin = loopmemStandingNotes({
      baseUrl: "http://mem",
      agentId: "compass",
      fetch: async () => new Response("{}", { status: 401 }),
    });
    await expect(contextFrom(plugin)).rejects.toMatchObject({ code: "auth_failed" });
  });
});

const URL_ = (process.env.LOOPMEM_LIVE_URL ?? "").trim();

describe.skipIf(URL_ === "")("an agent with standing notes on a real LoopMem server", () => {
  const servers: ScriptedModelServer[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => s.close()));
  });

  it("receives the instructions stored in LoopMem in its context", async () => {
    const connection = {
      baseUrl: URL_,
      ...(process.env.LOOPMEM_LIVE_API_KEY === undefined
        ? {}
        : { apiKey: process.env.LOOPMEM_LIVE_API_KEY }),
    };
    const agentId = `bot-${randomBytes(4).toString("hex")}`;
    const instruction = `Sign every answer as Compass-${randomBytes(3).toString("hex")}.`;
    await new LoopMemAdapter(connection).remember({ agentId }, instruction, {
      category: "instructions",
    });
    const model = await startScriptedModelServer({ steps: [{ text: "ok" }] });
    servers.push(model);
    const agent = await Agent.create({
      apiKey: "local",
      model: model.model,
      local: { cwd: process.cwd() },
      plugins: [loopmemStandingNotes({ ...connection, agentId })],
    });

    try {
      await (await agent.send("What is new this week?")).wait();
    } finally {
      await agent[Symbol.asyncDispose]?.();
    }

    expect(model.requests).toHaveLength(1);
    expect(JSON.stringify(model.requests[0]?.messages)).toContain(instruction);
  }, 60_000);
});
