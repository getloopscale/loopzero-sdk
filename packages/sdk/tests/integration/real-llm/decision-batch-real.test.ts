/**
 * `evaluateDecisions` and decision confidence against real models on OpenRouter.
 *
 * Skipped unless `LOOPZERO_LIVE_DECISIONS=1` AND an OpenRouter key is set: every case spends real
 * tokens. The batch runs on `openrouter/google/gemini-2.5-flash-lite`, which OpenRouter serves
 * without log probabilities (observed 2026-12-01), so its confidence must come back absent, never
 * invented. `openrouter/openai/gpt-4o-mini` returns them, and the last case reads them.
 */

import { describe, expect, it } from "vitest";

import { evaluateDecision, evaluateDecisions } from "../../../src/decision.js";
import { useTempCwd } from "../../helpers/temp-workspace.js";
import { resolveRealLlmEnv } from "./_helpers/real-llm-env.js";

useTempCwd();

const env = resolveRealLlmEnv("openrouter");
const enabled = process.env.LOOPZERO_LIVE_DECISIONS === "1" && !env.shouldSkip;
const BATCH_MODEL = "openrouter/google/gemini-2.5-flash-lite";
const LOGPROBS_MODEL = "openrouter/openai/gpt-4o-mini";

const TICKETS = [
  "Checkout returns HTTP 500 for every customer since 09:00. Nobody can pay.",
  "Please change the billing email on our account to finance@example.com.",
  "The login page shows a 502 for the whole team since this morning's deploy.",
  "Could you send me last year's invoices as PDF when you have a moment?",
];

describe.skipIf(!enabled)("real-llm: decision batches and confidence", () => {
  it("answers_a_batch_of_four_with_bounded_concurrency_in_input_order", async () => {
    const outcomes = await evaluateDecisions(
      TICKETS.map((ticket) => ({
        kind: "boolean" as const,
        question: "Is this an outage that stops customers from using the product?",
        context: ticket,
      })),
      { model: BATCH_MODEL, apiKey: env.apiKey, concurrency: 2, confidence: true },
    );

    expect(outcomes.map((o) => o.index)).toEqual([0, 1, 2, 3]);
    expect(outcomes.map((o) => (o.ok ? o.result.value : o.error.message))).toEqual([
      true,
      false,
      true,
      false,
    ]);
    for (const outcome of outcomes) {
      if (!outcome.ok) continue;
      expect(outcome.result.confidence).toMatchObject({
        available: false,
        reason: "provider_returned_no_logprobs",
      });
    }
  }, 120_000);

  it("reads_confidence_from_a_model_that_returns_logprobs", async () => {
    const result = await evaluateDecision(
      {
        kind: "choice",
        question: "Which team should handle this ticket?",
        context: "I was charged twice for my March invoice and want a refund.",
        options: { billing: "Invoices and refunds", support: "Outages and bugs" },
      },
      { model: LOGPROBS_MODEL, apiKey: env.apiKey, confidence: true },
    );

    expect(result.value).toBe("billing");
    const confidence = result.confidence;
    if (confidence?.available !== true) {
      throw new Error(`expected logprobs, got ${JSON.stringify(confidence)}`);
    }
    expect(confidence.probeAnswer).toBe("billing");
    expect(confidence.valueProbability).toBeGreaterThan(0.5);
    expect(confidence.coveredMass).toBeLessThanOrEqual(1.000001);
  }, 60_000);
});
