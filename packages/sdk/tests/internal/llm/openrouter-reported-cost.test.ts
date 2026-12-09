/**
 * The amount OpenRouter charged for a request, read from the response's `usage.cost` and reported
 * as the run's actual cost (getloopscale/loopzero#57).
 *
 * OpenRouter documents that every Chat Completions response carries `usage.cost`, "the total amount
 * charged to your account", with no request parameter, and gives this final streamed chunk as its
 * example (https://openrouter.ai/docs/use-cases/usage-accounting, read on 2026-12-09). Before, a
 * model missing from the bundled price snapshot left the run unpriced: on 2026-12-09 every LoopClaw
 * turn on `openrouter/anthropic/claude-sonnet-5.5` logged `cost=unpriced`.
 */

import { describe, expect, it } from "vitest";

import { runUsageAndCost } from "../../../src/internal/agent-loop/loop-finalize.js";
import type { AgentLoopInputs } from "../../../src/internal/agent-loop/types.js";
import { accumulateUsage } from "../../../src/internal/agent-loop/usage-and-cost.js";
import { UsageAccumulator } from "../../../src/internal/budget/usage-accumulator.js";
import { __testing__OpenAIStreamAccumulator } from "../../../src/internal/llm/openai.js";

type Chunk = Parameters<InstanceType<typeof __testing__OpenAIStreamAccumulator>["consume"]>[0];

/** The final chunk of OpenRouter's documented example, with `cost` as given. */
const finalChunk = (cost: unknown): Chunk =>
  ({
    object: "chat.completion.chunk",
    choices: [],
    usage: {
      completion_tokens: 2,
      completion_tokens_details: { reasoning_tokens: 0 },
      cost,
      cost_details: { upstream_inference_cost: 19 },
      prompt_tokens: 194,
      prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 100, audio_tokens: 0 },
      total_tokens: 196,
    },
  }) as unknown as Chunk;

function finishOf(provider: string, cost: unknown) {
  const accumulator = new __testing__OpenAIStreamAccumulator(false, provider);
  accumulator.consume({ choices: [{ delta: { content: "hi" } }] } as unknown as Chunk);
  accumulator.consume(finalChunk(cost));
  return accumulator.finish();
}

const inputs = (modelId: string) =>
  ({ model: { id: modelId }, llm: { name: "openrouter" } }) as unknown as AgentLoopInputs;

function runCost(modelId: string, ...costs: unknown[]) {
  const usage = new UsageAccumulator();
  for (const cost of costs) accumulateUsage(usage, finishOf("openrouter", cost));
  return runUsageAndCost(inputs(modelId), { usage } as never).cost;
}

describe("the cost OpenRouter reports", () => {
  it("an openrouter finish carries the reported cost", () => {
    expect(finishOf("openrouter", 0.95).reportedCostUsd).toBe(0.95);
  });

  it("another provider reporting a cost field is not taken as openrouter billing", () => {
    expect(finishOf("openai", 0.95).reportedCostUsd).toBeUndefined();
  });

  it("a numeric string cost is read as a number", () => {
    expect(finishOf("openrouter", "0.95").reportedCostUsd).toBe(0.95);
  });

  it("a negative or non numeric cost is dropped", () => {
    expect(finishOf("openrouter", -1).reportedCostUsd).toBeUndefined();
    expect(finishOf("openrouter", "free").reportedCostUsd).toBeUndefined();
  });

  it("a run on a model the price snapshot lacks is priced from the reported cost", () => {
    const cost = runCost("openrouter/acme/not-in-any-snapshot", 0.0123);

    expect(cost).toMatchObject({ amountUsd: 0.0123, status: "actual", source: "openrouter_api" });
  });

  it("a multi request run sums the reported costs", () => {
    expect(runCost("openrouter/acme/not-in-any-snapshot", 0.01, 0.0025)?.amountUsd).toBe(0.0125);
  });

  it("a run where one request reported no cost falls back to the snapshot", () => {
    const cost = runCost("openrouter/acme/not-in-any-snapshot", 0.01, undefined);

    expect(cost).toMatchObject({ status: "unknown", amountUsd: undefined });
  });
});
