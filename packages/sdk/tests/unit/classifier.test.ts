/**
 * `Classifier` and what is built on it: `ClassifierProcessor` (a guardrail), `classifierStep` (a
 * workflow step) and `Scorers.classifier` (an eval scorer).
 *
 * The native backend runs against a fake `fetch` that answers in System One's documented shape;
 * every other test uses a scripted `ClassifierBackend`, the extension point a caller implements.
 */

import { describe, expect, it } from "vitest";
import {
  Classifier,
  ClassifierBackend,
  type ClassifierBackendOutcome,
  ClassifierError,
  ClassifierProcessor,
} from "../../src/decision.js";
import { DecisionRequestError } from "../../src/decision-evaluation.js";
import { ConfigurationError } from "../../src/errors.js";
import { NativeDecisionError } from "../../src/native-decision-errors.js";
import { Scorers } from "../../src/scorers.js";
import type { DecisionQuestion } from "../../src/types/decision.js";
import type { InputProcessorContext, OutputProcessorContext } from "../../src/types/processors.js";
import { classifierStep, fn, Workflow } from "../../src/workflow.js";
import { jsonResponse, rejectionOf, scriptedFetch } from "../helpers/scripted-fetch.js";

const KEY = "classifier_example_not_real";

const QUESTIONS = {
  toxic: { kind: "boolean", question: "Is the message abusive?" },
  route: {
    kind: "choice",
    question: "Which team should answer?",
    options: { billing: "Payments.", support: "Everything else." },
  },
  urgency: { kind: "score", question: "How urgent is it?", min: 1, max: 3, integer: true },
} as const;

const ANSWERED: ClassifierBackendOutcome[] = [
  { ok: true, value: false, reason: "not abusive", model: "fake-1", usage: usage(10, 1) },
  { ok: true, value: "billing", reason: "a refund", model: "fake-1", usage: usage(10, 1) },
  { ok: true, value: 3, reason: "today", model: "fake-1", usage: usage(10, 1) },
];

function usage(inputTokens: number, outputTokens: number) {
  return { inputTokens, outputTokens };
}

/** A backend that returns `outcomes` and records the questions it was asked. */
function scripted(outcomes: readonly ClassifierBackendOutcome[], sharedUsage = false) {
  const asked: (readonly DecisionQuestion[])[] = [];
  const backend: ClassifierBackend = {
    model: "fake-1",
    sharedUsage,
    async answer(questions) {
      asked.push(questions);
      return outcomes;
    },
  };
  return { backend, asked };
}

function classifier(outcomes: readonly ClassifierBackendOutcome[] = ANSWERED) {
  const { backend, asked } = scripted(outcomes);
  return { classifier: Classifier.create({ id: "ticket", backend, questions: QUESTIONS }), asked };
}

describe("Classifier.create", () => {
  it("refuses an invalid question before any call", () => {
    const { backend } = scripted(ANSWERED);

    const create = () =>
      Classifier.create({
        id: "bad",
        backend,
        questions: { route: { kind: "choice", question: "Which?", options: [] } },
      });

    expect(create).toThrow(DecisionRequestError);
  });

  it("refuses an empty id", () => {
    const { backend } = scripted(ANSWERED);

    expect(() => Classifier.create({ id: " ", backend, questions: QUESTIONS })).toThrow();
  });
});

describe("Classifier.decide", () => {
  it("answers every question by name, each with the state as its context", async () => {
    const { classifier: ticket, asked } = classifier();

    const result = await ticket.decide({ state: { text: "Refund me" } });

    expect(result.classifierId).toBe("ticket");
    expect(result.answers.toxic).toEqual({
      type: "answer",
      value: false,
      reason: "not abusive",
      model: "fake-1",
    });
    expect(result.answers.route.type === "answer" && result.answers.route.value).toBe("billing");
    expect(result.answers.urgency.type === "answer" && result.answers.urgency.value).toBe(3);
    expect(asked[0]?.map((question) => question.context)).toEqual([
      { text: "Refund me" },
      { text: "Refund me" },
      { text: "Refund me" },
    ]);
  });

  it("adds up usage per question, and counts a shared request once", async () => {
    const perQuestion = await classifier().classifier.decide({ state: "x" });
    const { backend } = scripted(ANSWERED, true);
    const shared = await Classifier.create({ id: "s", backend, questions: QUESTIONS }).decide({
      state: "x",
    });

    expect(perQuestion.usage).toEqual({ inputTokens: 30, outputTokens: 3 });
    expect(shared.usage).toEqual({ inputTokens: 10, outputTokens: 1 });
  });

  it("returns a refusal as that question's answer, not as an error", async () => {
    const refused: ClassifierBackendOutcome = {
      ok: false,
      refused: true,
      error: new Error("the model declined"),
    };
    const { classifier: ticket } = classifier([refused, ANSWERED[1]!, ANSWERED[2]!]);

    const result = await ticket.decide({ state: "x" });

    expect(result.answers.toxic).toEqual({
      type: "refusal",
      reason: "the model declined",
      model: "fake-1",
    });
  });

  it("throws ClassifierError naming each failed question", async () => {
    const failed: ClassifierBackendOutcome = {
      ok: false,
      refused: false,
      error: new Error("HTTP 500"),
    };
    const { classifier: ticket } = classifier([ANSWERED[0]!, failed, ANSWERED[2]!]);

    const error = await rejectionOf(ticket.decide({ state: "x" }));

    expect(error).toBeInstanceOf(ClassifierError);
    expect((error as ClassifierError).code).toBe("classifier_failed");
    expect((error as ClassifierError).failures.map((failure) => failure.question)).toEqual([
      "route",
    ]);
  });

  it("throws when the backend returns a different number of outcomes", async () => {
    const { classifier: ticket } = classifier([ANSWERED[0]!]);

    const error = await rejectionOf(ticket.decide({ state: "x" }));

    expect(error).toBeInstanceOf(ClassifierError);
  });

  it("asks a native provider every question in one request and maps its probabilities", async () => {
    const { fetch, sent } = scriptedFetch(
      jsonResponse({
        model: "jev-latest",
        answers: {
          q0: { type: "noul", noul: 0.2 },
          q1: {
            type: "choice",
            choice: "billing",
            probabilities: { billing: 0.7, support: 0.3 },
            confidence: 0.6,
          },
          q2: {
            type: "score",
            score: 1.6,
            probabilities: { "0": 0.1, "1": 0.2, "2": 0.7 },
            confidence: 0.5,
          },
        },
        usage: { input_tokens: 80, output_tokens: 0 },
      }),
    );
    const backend = ClassifierBackend.native({ provider: "typesafe", apiKey: KEY, fetch });
    const ticket = Classifier.create({ id: "ticket", backend, questions: QUESTIONS });

    const result = await ticket.decide({ state: "Refund me" });

    expect(sent).toHaveLength(1);
    expect(result.usage).toEqual({ inputTokens: 80, outputTokens: 0 });
    expect(result.answers.toxic.type === "answer" && result.answers.toxic.probabilities).toEqual({
      true: 0.2,
      false: 0.8,
    });
    expect(
      result.answers.urgency.type === "answer" && result.answers.urgency.probabilities,
    ).toEqual({ "1": 0.1, "2": 0.2, "3": 0.7 });
  });

  it("keeps a native provider's typed error as the failure's cause", async () => {
    const { fetch } = scriptedFetch(jsonResponse({ error: "down" }, 503));
    const backend = ClassifierBackend.native({
      provider: "subq",
      apiKey: KEY,
      fetch,
    });
    const ticket = Classifier.create({ id: "ticket", backend, questions: QUESTIONS });

    const error = (await rejectionOf(ticket.decide({ state: "x" }))) as ClassifierError;

    expect(error.failures[0]?.error).toBeInstanceOf(NativeDecisionError);
    expect(error.isRetryable).toBe(true);
  });
});

function controls() {
  const warnings: string[] = [];
  const abort = (reason: string): never => {
    throw new Error(`aborted: ${reason}`);
  };
  return { warnings, abort, warn: (message: string) => warnings.push(message) };
}

function inputContext(message: string): InputProcessorContext & { warnings: string[] } {
  return { message, agentId: "agent-1", ...controls() };
}

describe("ClassifierProcessor", () => {
  it("lets the message through when onResult returns nothing", async () => {
    const { classifier: ticket } = classifier();
    const processor = ClassifierProcessor.create({ classifier: ticket, onResult: () => undefined });

    const out = await processor.processInput?.(inputContext("Refund me"));

    expect(out).toBeUndefined();
  });

  it("rewrites the output with the text onResult returns", async () => {
    const { classifier: ticket } = classifier();
    const processor = ClassifierProcessor.create({
      classifier: ticket,
      onResult: (answers) =>
        answers.route.type === "answer" ? `[${answers.route.value}]` : undefined,
    });
    const ctx: OutputProcessorContext = { text: "Sure.", agentId: "agent-1", ...controls() };

    const out = await processor.processOutput?.(ctx);

    expect(out).toBe("[billing]");
  });

  it("blocks through ctx.abort and records the decision as aborted", async () => {
    const { classifier: ticket } = classifier();
    const decisions: string[] = [];
    const processor = ClassifierProcessor.create({
      classifier: ticket,
      onResult: (_answers, ctx) => ctx.abort("abusive"),
      onDecision: (decision) => {
        decisions.push(decision.outcome);
      },
    });

    const error = await rejectionOf(Promise.resolve(processor.processInput?.(inputContext("x"))));

    expect((error as Error).message).toBe("aborted: abusive");
    expect(decisions).toEqual(["aborted"]);
  });

  it("fails closed by default when the classifier cannot judge", async () => {
    const failed: ClassifierBackendOutcome = {
      ok: false,
      refused: false,
      error: new Error("down"),
    };
    const { classifier: ticket } = classifier([failed, failed, failed]);
    const processor = ClassifierProcessor.create({ classifier: ticket, onResult: () => undefined });

    const error = await rejectionOf(Promise.resolve(processor.processInput?.(inputContext("x"))));

    expect((error as Error).message).toContain('classifier "ticket" could not judge the input');
  });

  it("lets the text through with a warning under errorStrategy warn", async () => {
    const failed: ClassifierBackendOutcome = {
      ok: false,
      refused: false,
      error: new Error("down"),
    };
    const { classifier: ticket } = classifier([failed, failed, failed]);
    const decisions: string[] = [];
    const processor = ClassifierProcessor.create({
      classifier: ticket,
      errorStrategy: "warn",
      onResult: () => undefined,
      onDecision: (decision) => {
        decisions.push(decision.outcome);
      },
    });
    const ctx = inputContext("x");

    const out = await processor.processInput?.(ctx);

    expect(out).toBeUndefined();
    expect(ctx.warnings).toHaveLength(1);
    expect(decisions).toEqual(["failed_open"]);
  });

  it("skips the call for whitespace-only text", async () => {
    const { classifier: ticket, asked } = classifier();
    const processor = ClassifierProcessor.create({ classifier: ticket, onResult: () => undefined });

    await processor.processInput?.(inputContext("   "));

    expect(asked).toHaveLength(0);
  });

  it("cuts the text at maxInputLength without splitting a surrogate pair", async () => {
    const { classifier: ticket, asked } = classifier();
    const processor = ClassifierProcessor.create({
      classifier: ticket,
      maxInputLength: 3,
      onResult: () => undefined,
    });

    await processor.processInput?.(inputContext("ab😀cd"));

    expect(asked[0]?.[0]?.context).toBe("ab");
  });

  it("refuses an invalid maxInputLength", () => {
    const { classifier: ticket } = classifier();

    const create = () =>
      ClassifierProcessor.create({
        classifier: ticket,
        maxInputLength: 0,
        onResult: () => undefined,
      });

    expect(create).toThrow(ConfigurationError);
  });
});

describe("classifierStep", () => {
  it("routes a workflow on the classifier's answer", async () => {
    const { classifier: ticket } = classifier();
    const wf = Workflow.create({ name: "triage" })
      .then(fn("seed", async () => "Refund me"))
      .then(classifierStep(ticket))
      .branch(
        [
          [
            (result) => {
              const { route } = (result as Awaited<ReturnType<typeof ticket.decide>>).answers;
              return route.type === "answer" && route.value === "billing";
            },
            [fn("billing", async () => "billing team")],
          ],
        ],
        { id: "route" },
      )
      .commit();

    const run = await wf.run(undefined);

    expect(run.status).toBe("completed");
    expect(run.output).toBe("billing team");
  });
});

describe("Scorers.classifier", () => {
  it("scores a choice 1 when the label is passing", async () => {
    const { classifier: ticket } = classifier();
    const scorer = Scorers.classifier({
      classifier: ticket,
      question: "route",
      passing: ["billing"],
    });

    const score = await scorer.score("answer", undefined, undefined);

    expect(score).toMatchObject({ score: 1 });
  });

  it("scales a score answer onto 0 to 1", async () => {
    const { classifier: ticket } = classifier();
    const scorer = Scorers.classifier({ classifier: ticket, question: "urgency" });

    const score = await scorer.score("answer", undefined, undefined);

    expect(score).toMatchObject({ score: 1 });
  });

  it("refuses passing on a question that is not a choice", () => {
    const { classifier: ticket } = classifier();

    const create = () =>
      Scorers.classifier({ classifier: ticket, question: "toxic", passing: ["true"] });

    expect(create).toThrow(ConfigurationError);
  });
});
