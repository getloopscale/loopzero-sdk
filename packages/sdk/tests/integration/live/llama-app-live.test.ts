/**
 * The `llama-app` builtin against a real llama-server, the server inside llama.cpp's desktop app.
 *
 * Skipped unless `LOOPZERO_LIVE_LLAMA_APP=1`. It expects llama-server at `http://127.0.0.1:9931`
 * (or `LLAMA_APP_HOST`) serving one model, whose id `models.list` returns. First run on 2026-12-07
 * on Linux with llama.cpp b13043 and SmolLM2-135M-Instruct Q8_0, started the way the app starts it:
 *
 *   llama-server -m SmolLM2-135M-Instruct-Q8_0.gguf --alias smollm2-135m --host 127.0.0.1 --port 9931
 *   LOOPZERO_LIVE_LLAMA_APP=1 \
 *     pnpm --filter=loopzero-sdk exec vitest run tests/integration/live/llama-app-live.test.ts
 */

import { describe, expect, it } from "vitest";

import { Agent, LoopZero } from "../../../src/index.js";
import { useTempCwd } from "../../helpers/temp-workspace.js";

useTempCwd("loopzero-llama-app-live-");

const enabled = process.env.LOOPZERO_LIVE_LLAMA_APP === "1";

describe.skipIf(!enabled)("live: llama-app", () => {
  it("lists the served model and finishes a run on it without a key", async () => {
    const models = await LoopZero.models.list({ provider: "llama-app" });
    expect(models.length).toBeGreaterThan(0);
    const model = models[0]?.id ?? "";

    const agent = await Agent.create({
      model: { id: `llama-app/${model}` },
      providers: { routes: [{ capability: "chat", provider: "llama-app" }] },
      local: { cwd: process.cwd() },
    });
    try {
      const run = await agent.send("Say hello.");
      const result = await run.wait();

      expect(result.status, result.error?.message).toBe("finished");
      expect((result.result ?? "").length).toBeGreaterThan(0);
    } finally {
      await agent.dispose?.();
    }
  }, 120_000);
});
