/**
 * Typed decisions against a real model through OpenRouter.
 *
 * Skipped unless `LOOPZERO_LIVE=1` AND an OpenRouter key is set: every case spends real tokens.
 * Model: `LOOPZERO_LIVE_MODEL`, default `openrouter/google/gemini-2.5-flash-lite`. The questions
 * are chosen so the right answer is not a matter of taste; the assertions check the answer's type
 * and the obvious value, which is what a caller branches on.
 */

import { describe, expect, it } from "vitest";

import { evaluateDecision } from "../../../src/decision.js";
import { Agent } from "../../../src/index.js";
import { useTempCwd } from "../../helpers/temp-workspace.js";
import { resolveRealLlmEnv } from "./_helpers/real-llm-env.js";

useTempCwd();

const env = resolveRealLlmEnv("openrouter");
const enabled = process.env.LOOPZERO_LIVE === "1" && !env.shouldSkip;
const model = process.env.LOOPZERO_LIVE_MODEL ?? "openrouter/google/gemini-2.5-flash-lite";

const OUTAGE = "Checkout has returned HTTP 500 for every customer since 09:00. Nobody can pay.";

describe.skipIf(!enabled)(`real-llm: typed decisions (${model})`, () => {
  it("answers a boolean question with true and a reason", async () => {
    const result = await evaluateDecision(
      { kind: "boolean", question: "Is this a service outage?", context: OUTAGE },
      { model, apiKey: env.apiKey },
    );
    expect(result.value).toBe(true);
    expect(result.reason.length).toBeGreaterThan(0);
  }, 60_000);

  it("answers a choice question with one of the declared labels", async () => {
    const result = await evaluateDecision(
      {
        kind: "choice",
        question: "Which team should handle this ticket?",
        context: "I was charged twice for my March invoice and want a refund.",
        options: {
          billing: "Invoices, refunds and incorrect charges",
          support: "Technical problems and outages",
          sales: "Pricing and purchasing questions",
        },
      },
      { model, apiKey: env.apiKey },
    );
    expect(result.value).toBe("billing");
  }, 60_000);

  it("answers a score question with a whole number inside the range", async () => {
    const result = await evaluateDecision(
      {
        kind: "score",
        question: "How urgent is this, from 1 (no disruption) to 5 (widespread outage)?",
        context: OUTAGE,
        min: 1,
        max: 5,
        integer: true,
      },
      { model, apiKey: env.apiKey },
    );
    expect(Number.isInteger(result.value)).toBe(true);
    expect(result.value).toBeGreaterThanOrEqual(4);
    expect(result.value).toBeLessThanOrEqual(5);
  }, 60_000);

  it("gives an agent with decisions the decision_evaluate tool and returns its validated answer", async () => {
    const answers: string[] = [];
    const agent = await Agent.create({
      apiKey: env.apiKey,
      model: { id: model },
      decisions: {},
      memory: { enabled: false },
      systemPrompt:
        "When asked to triage, call decision_evaluate exactly once with kind=choice and then " +
        "reply with the chosen label only.",
      onToolEnd: (event) => {
        if (event.toolName === "decision_evaluate") answers.push(String(event.result));
      },
    });
    try {
      const run = await agent.send(
        "Triage this ticket into one of the options billing, support or sales: " +
          '"Our whole team cannot log in since the deploy; the login page shows a 502."',
      );
      const result = await run.wait();

      expect(result.status).toBe("finished");
      expect(answers).toHaveLength(1);
      const answer = JSON.parse(answers[0] as string) as { kind: string; value: string };
      expect(answer.kind).toBe("choice");
      expect(answer.value).toBe("support");
    } finally {
      await agent.dispose();
    }
  }, 120_000);
});
