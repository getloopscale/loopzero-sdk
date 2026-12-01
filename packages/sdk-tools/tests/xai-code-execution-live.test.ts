/**
 * `code_execution` against the real xAI Responses API. Each run spends money: xAI bills $5 per
 * 1,000 code execution calls plus the model's tokens (docs.x.ai/developers/pricing, read
 * 2026-12-01).
 *
 * Skipped unless BOTH `LOOPZERO_LIVE_XAI_CODE_EXECUTION=1` (the `LOOPZERO_LIVE_*` convention of
 * `hub-tools-live.test.ts`) and `XAI_API_KEY` are set, so an exported key alone never triggers a
 * paid call during an ordinary test run. The key is read here and never printed.
 */

import { describe, expect, it } from "vitest";

import { createXaiCodeExecutionTool } from "../src/xai-code-execution.js";
import { runTool } from "./hub-recordings.js";

const apiKey = (process.env.XAI_API_KEY ?? "").trim();
const live = process.env.LOOPZERO_LIVE_XAI_CODE_EXECUTION === "1" && apiKey !== "";
const TIMEOUT = 120_000;

describe.skipIf(!live)("live: xAI code_execution", () => {
  it("runs_python_in_the_xai_sandbox_and_returns_its_result", { timeout: TIMEOUT }, async () => {
    const tool = createXaiCodeExecutionTool({ apiKey, timeoutMs: 90_000, maxTurns: 3 });

    const { raw, result } = await runTool(tool, {
      task: "Use Python to compute the sum of the squares of the integers from 1 to 100. Reply with the number only.",
    });

    expect(result).toMatchObject({ ok: true, provider: "xai", used_code_execution: true });
    expect(String(result.answer)).toContain("338350");
    expect(raw).not.toContain(apiKey);
  });
});
