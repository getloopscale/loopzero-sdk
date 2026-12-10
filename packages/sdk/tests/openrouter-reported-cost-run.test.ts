/**
 * A whole run on OpenRouter is priced from the `usage.cost` OpenRouter streams (getloopscale/loopzero#57).
 *
 * The unit tests beside the client fed a finish straight to the usage accumulator. Between the two,
 * the loop copies each round's finish into its own output field by field, and that copy left the
 * reported cost out: on 2026-12-09 `loopzero-sdk` 0.4.3 still returned `cost.status: "unknown"` for a
 * run on `openrouter/anthropic/claude-sonnet-5.5`, while OpenRouter had streamed
 * `usage.cost: 0.000224` for the same kind of request. This test goes through `Agent.create` and a
 * stub OpenRouter that streams that final chunk.
 */

import { createServer, type Server } from "node:http";
import { afterEach, beforeEach, expect, it } from "vitest";

import { Agent } from "../src/index.js";
import { useTempCwd } from "./helpers/temp-workspace.js";

useTempCwd("loopzero-openrouter-cost-");

const KEY = "sk-or-stub-0000000000";

const sse = (payload: unknown): string => `data: ${JSON.stringify(payload)}\n\n`;

/** The shape OpenRouter streamed on 2026-12-09: text, a stop, then usage with its cost and no choices. */
async function startOpenRouterStub(cost: number): Promise<Server> {
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.statusCode = 200;
      res.setHeader("content-type", "text/event-stream");
      res.write(sse({ choices: [{ index: 0, delta: { content: "oi" }, finish_reason: null }] }));
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }));
      res.write(
        sse({
          choices: [],
          usage: {
            prompt_tokens: 12,
            completion_tokens: 2,
            total_tokens: 14,
            cost,
            is_byok: false,
            prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
            cost_details: { upstream_inference_cost: cost },
          },
        }),
      );
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  return server;
}

let server: Server;

beforeEach(async () => {
  server = await startOpenRouterStub(0.000224);
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("bind failed");
  process.env.OPENROUTER_API_KEY = KEY;
  process.env.OPENROUTER_API_BASE_URL = `http://127.0.0.1:${String(address.port)}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_API_BASE_URL;
});

it("a run on OpenRouter reports the cost OpenRouter streamed as its actual cost", async () => {
  const agent = await Agent.create({
    apiKey: KEY,
    model: { id: "openrouter/acme/not-in-any-snapshot" },
    providers: { routes: [{ capability: "chat", provider: "openrouter" }] },
    local: { cwd: process.cwd() },
  });
  try {
    const run = await agent.send("diga oi");

    const result = await run.wait();

    expect(result.cost).toMatchObject({
      amountUsd: 0.000224,
      status: "actual",
      source: "openrouter_api",
    });
  } finally {
    await agent.dispose();
  }
});
