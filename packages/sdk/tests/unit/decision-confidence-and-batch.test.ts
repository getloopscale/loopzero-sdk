/**
 * `evaluateDecision({ confidence })` and `evaluateDecisions`. The model is scripted through the
 * injected agent factories; the probe's provider is a fake `LlmClient` whose finish comes from the
 * real chat-completions accumulator fed with OpenRouter chunks recorded on 2026-12-01, so the
 * log probabilities have the shape the client actually produces.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  type DecisionAgentDeps,
  DecisionAnswerError,
  DecisionRequestError,
  DecisionRunError,
  evaluateDecisionsWith,
  evaluateDecisionWith,
} from "../../src/decision-evaluation.js";
import { ConfigurationError } from "../../src/errors.js";
import { __testing__OpenAIStreamAccumulator } from "../../src/internal/llm/openai.js";
import type { LlmClient, LlmFinish, LlmRequest } from "../../src/internal/llm/types.js";
import type { AgentOptions, SDKAgent } from "../../src/types/agent.js";
import type { DecisionQuestion } from "../../src/types/decision.js";

const MODEL = "openrouter/scripted/model";
const DIR = join(import.meta.dirname, "../fixtures/openrouter-logprobs-recordings-2026-12-01");

type RecordedChunk = Parameters<
  InstanceType<typeof __testing__OpenAIStreamAccumulator>["consume"]
>[0];

function recordedFinish(file: string): LlmFinish {
  const chunks = JSON.parse(readFileSync(join(DIR, file), "utf8")) as RecordedChunk[];
  const accumulator = new __testing__OpenAIStreamAccumulator();
  for (const chunk of chunks) accumulator.consume(chunk);
  return accumulator.finish();
}

/** A provider client that records each request and ends every stream with `finish`. */
function probeClient(finish: LlmFinish | Error) {
  const requests: LlmRequest[] = [];
  const client: LlmClient = {
    name: "fake-probe",
    // biome-ignore lint/correctness/useYield: the probe stream emits no event before its finish.
    async *stream(request) {
      requests.push(request);
      if (finish instanceof Error) throw finish;
      return finish;
    },
  };
  return { client, requests };
}

/**
 * Agent factories whose model answers each question with `answers(message)`, through the real
 * `answer` tool handler. `inFlight` / `maxInFlight` count concurrent sends.
 */
function scriptedDeps(
  answers: (message: string) => unknown,
  extra: Partial<DecisionAgentDeps> = {},
) {
  const state = { inFlight: 0, maxInFlight: 0, created: 0 };
  const deps: DecisionAgentDeps = {
    create: async (options: AgentOptions) => {
      state.created += 1;
      const answerTool = options.tools?.find((t) => t.name === "answer");
      const agent = {
        agentId: `scripted-${state.created}`,
        send: async (message: string) => ({
          wait: async () => {
            state.inFlight += 1;
            state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
            // Yield so every worker that can start does, before any finishes.
            await new Promise((resolve) => setImmediate(resolve));
            await answerTool?.handler(answers(message) as Record<string, unknown>);
            state.inFlight -= 1;
            return {
              status: "finished",
              result: "done",
              usage: { inputTokens: 10, outputTokens: 2 },
            };
          },
        }),
        dispose: async () => {},
      };
      return agent as unknown as SDKAgent;
    },
    delete: async () => {},
    ...extra,
  };
  return { deps, state };
}

const isWaterWet = { kind: "boolean", question: "Is water wet?" } as const;

describe("evaluateDecision with confidence", () => {
  it("reports_the_recorded_logprobs_as_probabilities_of_each_answer", async () => {
    const probe = probeClient(recordedFinish("openai-gpt-4o-mini-stream-chunks.json"));
    const { deps } = scriptedDeps(() => ({ value: true, reason: "Water wets things." }), {
      probeTarget: () => ({ client: probe.client, model: "openai/gpt-4o-mini" }),
    });

    const result = await evaluateDecisionWith(isWaterWet, { model: MODEL, confidence: true }, deps);

    const confidence = result.confidence;
    if (confidence?.available !== true) throw new Error("expected an available confidence");
    expect(confidence.probeAnswer).toBe("true");
    expect(confidence.agreesWithValue).toBe(true);
    expect(confidence.valueProbability).toBeGreaterThan(0.5);
    expect(confidence.probabilities.false).toBeLessThan(confidence.probabilities.true ?? 0);
    expect(confidence.coveredMass).toBeCloseTo(
      (confidence.probabilities.true ?? 0) + (confidence.probabilities.false ?? 0),
    );
    expect(confidence.unobservedOptions).toEqual([]);
  });

  it("sends_a_one_token_probe_asking_for_ten_alternatives_by_default", async () => {
    const probe = probeClient(recordedFinish("openai-gpt-4o-mini-stream-chunks.json"));
    const { deps } = scriptedDeps(() => ({ value: true, reason: "r" }), {
      probeTarget: () => ({ client: probe.client, model: "openai/gpt-4o-mini" }),
    });

    await evaluateDecisionWith(isWaterWet, { model: MODEL, confidence: true }, deps);

    expect(probe.requests).toHaveLength(1);
    expect(probe.requests[0]).toMatchObject({
      model: "openai/gpt-4o-mini",
      maxTokens: 1,
      temperature: 0,
      logprobs: { topLogprobs: 10 },
    });
    const prompt = JSON.stringify(probe.requests[0]?.messages);
    expect(prompt).toContain("A. yes (true)");
    expect(prompt).toContain("B. no (false)");
  });

  it("says_confidence_is_absent_when_the_recorded_provider_sent_no_logprobs", async () => {
    const probe = probeClient(recordedFinish("google-gemini-2.5-flash-lite-stream-chunks.json"));
    const { deps } = scriptedDeps(() => ({ value: true, reason: "r" }), {
      probeTarget: () => ({ client: probe.client, model: "google/gemini-2.5-flash-lite" }),
    });

    const result = await evaluateDecisionWith(isWaterWet, { model: MODEL, confidence: true }, deps);

    expect(result.confidence).toEqual({
      available: false,
      reason: "provider_returned_no_logprobs",
      detail: "the provider answered the probe without token log probabilities",
    });
  });

  it("maps_letters_with_whitespace_to_choice_labels_and_lists_unobserved_options", async () => {
    const finish: LlmFinish = {
      stopReason: "max_tokens",
      text: " B",
      toolCalls: [],
      tokenLogprobs: [
        {
          token: " B",
          logprob: Math.log(0.7),
          topLogprobs: [
            { token: " B", logprob: Math.log(0.7) },
            { token: "B", logprob: Math.log(0.1) },
            { token: "A", logprob: Math.log(0.15) },
            { token: "Sure", logprob: Math.log(0.05) },
          ],
        },
      ],
    };
    const probe = probeClient(finish);
    const { deps } = scriptedDeps(() => ({ value: "support", reason: "An outage." }), {
      probeTarget: () => ({ client: probe.client, model: "m" }),
    });
    const question: DecisionQuestion = {
      kind: "choice",
      question: "Which team?",
      options: { billing: "Refunds", support: "Outages", sales: "Pricing" },
    };

    const result = await evaluateDecisionWith(question, { model: MODEL, confidence: true }, deps);

    const confidence = result.confidence;
    if (confidence?.available !== true) throw new Error("expected an available confidence");
    expect(confidence.probabilities.support).toBeCloseTo(0.8);
    expect(confidence.probabilities.billing).toBeCloseTo(0.15);
    expect(confidence.unobservedOptions).toEqual(["sales"]);
    expect(confidence.valueProbability).toBeCloseTo(0.8);
    expect(confidence.coveredMass).toBeCloseTo(0.95);
    expect(JSON.stringify(probe.requests[0]?.messages)).toContain("B. support: Outages");
  });

  it("gives_a_score_question_no_confidence_and_sends_no_probe", async () => {
    const probe = probeClient(recordedFinish("openai-gpt-4o-mini-stream-chunks.json"));
    const { deps } = scriptedDeps(() => ({ value: 4, reason: "r" }), {
      probeTarget: () => ({ client: probe.client, model: "m" }),
    });

    const result = await evaluateDecisionWith(
      { kind: "score", question: "How urgent?", min: 1, max: 5 },
      { model: MODEL, confidence: true },
      deps,
    );

    expect(result.confidence).toMatchObject({ available: false, reason: "score_question" });
    expect(probe.requests).toHaveLength(0);
  });

  it("reports_a_failed_probe_with_its_message_and_keeps_the_valid_answer", async () => {
    const probe = probeClient(new Error("openrouter API error: 400 logprobs not supported"));
    const { deps } = scriptedDeps(() => ({ value: false, reason: "r" }), {
      probeTarget: () => ({ client: probe.client, model: "m" }),
    });

    const result = await evaluateDecisionWith(isWaterWet, { model: MODEL, confidence: true }, deps);

    expect(result.value).toBe(false);
    expect(result.confidence).toEqual({
      available: false,
      reason: "probe_failed",
      detail: "openrouter API error: 400 logprobs not supported",
    });
  });

  it("adds_the_probe_tokens_to_the_decision_usage", async () => {
    const finish = recordedFinish("openai-gpt-4o-mini-stream-chunks.json");
    const probe = probeClient(finish);
    const { deps } = scriptedDeps(() => ({ value: true, reason: "r" }), {
      probeTarget: () => ({ client: probe.client, model: "m" }),
    });

    const result = await evaluateDecisionWith(isWaterWet, { model: MODEL, confidence: true }, deps);

    expect(result.usage).toEqual({
      inputTokens: 10 + (finish.inputTokens ?? 0),
      outputTokens: 2 + (finish.outputTokens ?? 0),
    });
  });

  it("sends_no_probe_and_sets_no_confidence_when_confidence_is_not_asked", async () => {
    const probe = probeClient(recordedFinish("openai-gpt-4o-mini-stream-chunks.json"));
    const { deps } = scriptedDeps(() => ({ value: true, reason: "r" }), {
      probeTarget: () => ({ client: probe.client, model: "m" }),
    });

    const result = await evaluateDecisionWith(isWaterWet, { model: MODEL }, deps);

    expect("confidence" in result).toBe(false);
    expect(probe.requests).toHaveLength(0);
  });

  it("refuses_a_top_logprobs_above_twenty_before_any_model_call", async () => {
    const { deps, state } = scriptedDeps(() => ({ value: true, reason: "r" }));

    const error = await evaluateDecisionWith(
      isWaterWet,
      { model: MODEL, confidence: { topLogprobs: 21 } },
      deps,
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DecisionRequestError);
    expect((error as Error).message).toContain(
      "confidence.topLogprobs must be an integer from 1 to 20",
    );
    expect(state.created).toBe(0);
  });
});

describe("evaluateDecisions", () => {
  const questions = ["q0", "q1", "q2", "q3", "q4", "q5"].map(
    (id) => ({ kind: "boolean", question: `Is ${id} urgent?` }) as const,
  );

  it("returns_one_outcome_per_question_in_input_order", async () => {
    const { deps } = scriptedDeps((message) => ({
      value: message.includes("q3"),
      reason: "scripted",
    }));

    const outcomes = await evaluateDecisionsWith(questions, { model: MODEL }, deps);

    expect(outcomes.map((o) => o.index)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(outcomes.map((o) => (o.ok ? o.result.value : "failed"))).toEqual([
      false,
      false,
      false,
      true,
      false,
      false,
    ]);
  });

  it("never_runs_more_decisions_at_once_than_the_concurrency_bound", async () => {
    const { deps, state } = scriptedDeps(() => ({ value: true, reason: "r" }));

    await evaluateDecisionsWith(questions, { model: MODEL, concurrency: 2 }, deps);

    expect(state.maxInFlight).toBe(2);
    expect(state.created).toBe(6);
  });

  it("returns_the_typed_error_of_a_failed_item_and_keeps_the_others", async () => {
    const { deps } = scriptedDeps((message) =>
      message.includes("q1") ? { value: "maybe", reason: "r" } : { value: true, reason: "r" },
    );

    const outcomes = await evaluateDecisionsWith(questions, { model: MODEL, maxRetries: 0 }, deps);

    const failed = outcomes[1];
    expect(failed?.ok).toBe(false);
    if (failed?.ok === false) expect(failed.error).toBeInstanceOf(DecisionAnswerError);
    expect(outcomes.filter((o) => o.ok)).toHaveLength(5);
  });

  it("returns_an_invalid_question_as_a_request_error_outcome", async () => {
    const { deps } = scriptedDeps(() => ({ value: "a", reason: "r" }));
    const bad = { kind: "choice", question: "Pick", options: ["only-one"] } as const;

    const [outcome] = await evaluateDecisionsWith([bad], { model: MODEL }, deps);

    expect(outcome?.ok).toBe(false);
    if (outcome?.ok === false) expect(outcome.error).toBeInstanceOf(DecisionRequestError);
  });

  it("wraps_an_agent_creation_failure_as_a_run_error_with_its_cause", async () => {
    const missingKey = new ConfigurationError("No provider client could be resolved", {
      code: "provider_unresolved",
    });
    const { deps } = scriptedDeps(() => ({ value: true, reason: "r" }), {
      create: async () => {
        throw missingKey;
      },
    });

    const [outcome] = await evaluateDecisionsWith([isWaterWet], { model: MODEL }, deps);

    if (outcome?.ok !== false) throw new Error("expected a failed outcome");
    expect(outcome.error).toBeInstanceOf(DecisionRunError);
    expect(outcome.error.code).toBe("decision_run_failed");
    expect(outcome.error.cause).toBe(missingKey);
  });

  it("fails_every_item_as_cancelled_when_the_signal_is_already_aborted", async () => {
    const { deps, state } = scriptedDeps(() => ({ value: true, reason: "r" }));
    const controller = new AbortController();
    controller.abort();

    const outcomes = await evaluateDecisionsWith(
      questions,
      { model: MODEL, signal: controller.signal },
      deps,
    );

    expect(state.created).toBe(0);
    for (const outcome of outcomes) {
      if (outcome.ok) throw new Error("expected every item to fail");
      expect(outcome.error.code).toBe("decision_cancelled");
    }
  });

  it("returns_an_empty_list_for_no_questions", async () => {
    const { deps } = scriptedDeps(() => ({ value: true, reason: "r" }));

    expect(await evaluateDecisionsWith([], { model: MODEL }, deps)).toEqual([]);
  });

  it("refuses_a_concurrency_of_zero_before_any_model_call", async () => {
    const { deps, state } = scriptedDeps(() => ({ value: true, reason: "r" }));

    const error = await evaluateDecisionsWith(
      questions,
      { model: MODEL, concurrency: 0 },
      deps,
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DecisionRequestError);
    expect((error as Error).message).toContain(
      "concurrency must be an integer from 1 to 32, got 0",
    );
    expect(state.created).toBe(0);
  });
});
