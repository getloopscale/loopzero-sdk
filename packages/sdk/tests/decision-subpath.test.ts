/**
 * The decision API lives on `loopzero-sdk/decision`, not on the root entry.
 *
 * The decision backends were most of the root bundle (`dist/index.js` was 51 KB gzipped against a
 * 34.5 KB budget, getloopscale/loopzero-sdk#10), and only a decision caller needs them. What stays on
 * the root is `AgentOptions.decisions`, which wires `decision_evaluate` into an agent.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import * as decision from "../src/decision.js";
import * as root from "../src/index.js";

const RUNTIME_NAMES = [
  "decide",
  "DecisionChecksumError",
  "DecisionEvaluateTool",
  "DecisionAnswerError",
  "DecisionRequestError",
  "DecisionRunError",
  "evaluateDecision",
  "evaluateDecisions",
  "sortLevantoItems",
  "tagLevantoContent",
  "estimateLiquidNumber",
  "evaluateLiquidDecision",
  "evaluateLiquidDecisions",
  "LiquidDecisionError",
  "LiquidUnsupportedQuestionError",
  "evaluateNativeDecision",
  "evaluateNativeDecisions",
  "NativeDecisionError",
  "NativeUnsupportedQuestionError",
  "evaluateRerankDecision",
  "RerankBackendError",
  "RerankUnsupportedQuestionError",
] as const;

describe("loopzero-sdk/decision", () => {
  it("exports every decision function and error class", () => {
    for (const name of RUNTIME_NAMES) {
      expect(decision, name).toHaveProperty(name);
    }
  });

  it("keeps them off the root entry", () => {
    const onRoot = RUNTIME_NAMES.filter((name) => name in root);
    expect(onRoot).toEqual([]);
  });

  it("is a published sub-path with ESM and CJS types", () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, "..", "package.json"), "utf8")) as {
      exports: Record<string, { import: { types: string }; require: { types: string } }>;
    };
    expect(pkg.exports["./decision"]?.import.types).toBe("./dist/decision.d.ts");
    expect(pkg.exports["./decision"]?.require.types).toBe("./dist/decision.d.cts");
  });
});
