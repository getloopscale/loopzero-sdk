/**
 * `ModelSelection.serviceTier` against the real OpenRouter API.
 *
 * Skipped unless `LOOPZERO_LIVE_SERVICE_TIER=1` and `OPENROUTER_API_KEY` are set. The model is
 * `LOOPZERO_SERVICE_TIER_MODEL`, by default `openai/gpt-6-luna`: on 2026-12-01 OpenRouter listed an
 * `openai/fast` endpoint with `service_tier: "priority"` for it at $0.20 per million input tokens,
 * the cheapest OpenAI model with a priority endpoint (`GET /api/v1/models/<id>/endpoints`). One run
 * costs a few millionths of a dollar.
 *
 *   LOOPZERO_LIVE_SERVICE_TIER=1 \
 *     pnpm --filter=loopzero-sdk exec vitest run tests/integration/live/openrouter-service-tier-live.test.ts
 */

import { describe, expect, it } from "vitest";

import { Agent } from "../../../src/index.js";
import { useTempCwd } from "../../helpers/temp-workspace.js";

useTempCwd("loopzero-service-tier-live-");

const apiKey = process.env.OPENROUTER_API_KEY ?? "";
const model = process.env.LOOPZERO_SERVICE_TIER_MODEL ?? "openai/gpt-6-luna";
const enabled = process.env.LOOPZERO_LIVE_SERVICE_TIER === "1" && apiKey.length > 0;

describe.skipIf(!enabled)("live: OpenRouter service tier", () => {
  it("reports_the_priority_tier_openrouter_served", async () => {
    const agent = await Agent.create({
      apiKey,
      model: { id: `openrouter/${model}`, serviceTier: "priority" },
      providers: { routes: [{ capability: "chat", provider: "openrouter" }] },
      local: { cwd: process.cwd() },
    });
    try {
      const run = await agent.send("Reply with the single letter A.");
      const result = await run.wait();

      expect(result.status, result.error?.message).toBe("finished");
      expect(result.servedServiceTier).toBe("priority");
    } finally {
      await agent.dispose?.();
    }
  }, 60_000);
});
