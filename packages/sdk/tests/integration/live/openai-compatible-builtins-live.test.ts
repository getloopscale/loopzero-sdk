/**
 * The OpenAI-compatible builtins added for OpenClaw parity, against each provider's real API.
 *
 * Each provider's block is skipped unless `LOOPZERO_LIVE_<PROVIDER>=1` and its key are set:
 * `ABLITERATION_API_KEY`, `PARTICLE_API_KEY` or `POOLSIDE_API_KEY`. The model is
 * `LOOPZERO_<PROVIDER>_MODEL`, or the profile's fallback model below. One run sends a one-line
 * prompt, so it costs a fraction of a cent. Abliteration passed on 2026-12-07 with a new
 * account's free credit.
 *
 *   LOOPZERO_LIVE_ABLITERATION=1 ABLITERATION_API_KEY=... \
 *     pnpm --filter=loopzero-sdk exec vitest run tests/integration/live/openai-compatible-builtins-live.test.ts
 */

import { describe, expect, it } from "vitest";

import { Agent } from "../../../src/index.js";
import { useTempCwd } from "../../helpers/temp-workspace.js";

useTempCwd("loopzero-openai-compatible-live-");

const PROVIDERS = [
  { name: "abliteration", keyVar: "ABLITERATION_API_KEY", model: "abliterated-model-large-flash" },
  { name: "particle", keyVar: "PARTICLE_API_KEY", model: "particle-ai/particle-1" },
  { name: "poolside", keyVar: "POOLSIDE_API_KEY", model: "poolside/laguna-s-2.1" },
] as const;

for (const provider of PROVIDERS) {
  const upper = provider.name.toUpperCase();
  const apiKey = process.env[provider.keyVar] ?? "";
  const enabled = process.env[`LOOPZERO_LIVE_${upper}`] === "1" && apiKey.length > 0;

  describe.skipIf(!enabled)(`live: ${provider.name} chat`, () => {
    it("finishes a one-line run", async () => {
      const model = process.env[`LOOPZERO_${upper}_MODEL`] ?? provider.model;

      const agent = await Agent.create({
        apiKey,
        model: { id: `${provider.name}/${model}` },
        providers: { routes: [{ capability: "chat", provider: provider.name }] },
        local: { cwd: process.cwd() },
      });
      try {
        const run = await agent.send("Reply with the single letter A and nothing else.");
        const result = await run.wait();

        expect(result.status, result.error?.message).toBe("finished");
        expect(result.result ?? "").toMatch(/A/);
      } finally {
        await agent.dispose?.();
      }
    }, 90_000);
  });
}
