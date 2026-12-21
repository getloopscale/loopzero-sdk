/**
 * `evaluateNativeDecisions` against the decision providers added beside the System One five:
 * TypeSafe, Baseten, Perplexity, HeyGen, Parallel, ScaleDown, OpenAI, the AI Gateway, Google and
 * Vertex AI, and the `box` question on TypeSafe and Liquid.
 *
 * No key for any of these exists on the machine that wrote this, so nothing here reached a
 * provider: a fake `fetch` checks the request the SDK builds and answers in the shape the
 * provider documents, read 2026-12-20. The OpenAI response keeps the values of the Vercel AI SDK's
 * OpenAI decision fixture (vercel/ai `94bffe07`); the Google answer keeps its fixture excerpt
 * (`confidence 0.6375, noul 0.3624`). Every other value is invented to fit the documented shape.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  type DecisionAgentDeps,
  DecisionRequestError,
  evaluateDecisionWith,
} from "../../src/decision-evaluation.js";
import { evaluateLiquidDecision } from "../../src/liquid-decision.js";
import { LiquidDecisionError } from "../../src/liquid-decision-errors.js";
import { evaluateNativeDecision, evaluateNativeDecisions } from "../../src/native-decision.js";
import {
  NativeDecisionError,
  NativeUnsupportedQuestionError,
} from "../../src/native-decision-errors.js";
import type {
  BooleanDecisionQuestion,
  BoxDecisionQuestion,
  ChoiceDecisionQuestion,
  ScoreDecisionQuestion,
} from "../../src/types/decision.js";
import type { NativeDecisionResult } from "../../src/types/native-decision.js";
import { jsonResponse, rejectionOf, scriptedFetch } from "../helpers/scripted-fetch.js";

const KEY = "provider_example_not_real";
// A 1x1 PNG, from OpenClaw `extensions/levanto/registration.test.ts`.
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aOZkAAAAASUVORK5CYII=";
const PNG = `data:image/png;base64,${PNG_BASE64}`;

const TICKET = "I was charged twice this month. Please refund one of the payments.";
const REFUND: BooleanDecisionQuestion = {
  kind: "boolean",
  question: "The customer is asking for a refund.",
  context: TICKET,
};
const TEAM: ChoiceDecisionQuestion = {
  kind: "choice",
  question: "Which team should handle this ticket?",
  context: TICKET,
  options: { billing: "Payments, invoices and refunds.", technical: "Bugs and outages." },
};
const SEVERITY: ScoreDecisionQuestion = {
  kind: "score",
  question: "How severe is the problem?",
  context: TICKET,
  min: 0,
  max: 1,
  integer: true,
};
const LOGO: BoxDecisionQuestion = {
  kind: "box",
  question: "Where is the company logo?",
  context: "A product photo.",
};

/** A System One answer body for REFUND, TEAM and SEVERITY, as `q0`, `q1`, `q2`. */
function systemOneAnswers(model: string) {
  return {
    model,
    answers: {
      q0: { type: "noul", noul: 0.91 },
      q1: {
        type: "choice",
        choice: "billing",
        probabilities: { billing: 0.95, technical: 0.05 },
        confidence: 0.9,
      },
      q2: { type: "score", score: 0.8, probabilities: { "0": 0.2, "1": 0.8 }, confidence: 0.6 },
    },
    usage: { input_tokens: 120, output_tokens: 0 },
  };
}

function results(
  outcomes: Awaited<ReturnType<typeof evaluateNativeDecisions>>,
): NativeDecisionResult[] {
  return outcomes.map((outcome) => {
    if (!outcome.ok) throw outcome.error;
    return outcome.result;
  });
}

/** Agent deps that fail the test if a question reaches a model. */
const NO_AGENT: DecisionAgentDeps = {
  create: async () => {
    throw new Error("a box question reached the chat model");
  },
} as unknown as DecisionAgentDeps;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("System One providers", () => {
  it.each([
    ["typesafe", "https://api.typesafe.ai/v1/systemone", "jev-latest", "authorization"],
    [
      "baseten",
      "https://inference.baseten.co/v1/systemone",
      "decision-models/baseten-bison-latest",
      "authorization",
    ],
    [
      "perplexity",
      "https://api.perplexity.ai/v1/decisions",
      "pplx-decider-latest",
      "authorization",
    ],
    [
      "heygen",
      "https://api.heygen.com/v3/models/decisions",
      "heygen-decision-1-turbo",
      "x-api-key",
    ],
  ] as const)("posts %s's documented request to %s", async (provider, url, model, header) => {
    const answer = systemOneAnswers(model);
    const { fetch, sent } = scriptedFetch(
      jsonResponse(provider === "heygen" ? { data: answer } : answer),
    );

    const outcomes = await evaluateNativeDecisions([REFUND, TEAM, SEVERITY], {
      provider,
      apiKey: KEY,
      fetch,
    });

    expect(sent[0]?.url).toBe(url);
    expect(sent[0]?.headers.get(header)).toBe(header === "x-api-key" ? KEY : `Bearer ${KEY}`);
    expect(sent[0]?.body).toEqual({
      model,
      state: TICKET,
      questions: {
        q0: { type: "noul", instructions: REFUND.question },
        q1: { type: "choice", instructions: TEAM.question, criteria: TEAM.options },
        q2: { type: "score", instructions: SEVERITY.question, criteria: ["0", "1"] },
      },
    });
    expect(results(outcomes).map((result) => [result.provider, result.value])).toEqual([
      [provider, true],
      [provider, "billing"],
      [provider, 1],
    ]);
  });

  it("reads the key from each provider's documented variable", async () => {
    vi.stubEnv("TYPESAFE_AI_API_KEY", "from_env_not_real");
    const { fetch, sent } = scriptedFetch(jsonResponse(systemOneAnswers("jev-latest")));

    await evaluateNativeDecisions([REFUND, TEAM, SEVERITY], { provider: "typesafe", fetch });

    expect(sent[0]?.headers.get("authorization")).toBe("Bearer from_env_not_real");
  });

  it("sends TypeSafe's images as assets named in the state, behind its image header", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(systemOneAnswers("jev-latest")));

    await evaluateNativeDecisions([REFUND, TEAM, SEVERITY], {
      provider: "typesafe",
      apiKey: KEY,
      fetch,
      images: [PNG],
    });

    expect(sent[0]?.headers.get("typesafe-danger-zone-images")).toBe("true");
    expect(sent[0]?.body.state).toBe(`${TICKET}\n\n<<image-1>>`);
    expect(sent[0]?.body.assets).toEqual({
      "<<image-1>>": { type: "image", format: "png", data_base64: PNG_BASE64 },
    });
    expect(sent[0]?.body.images).toBeUndefined();
  });

  it("sends TypeSafe's long-context header only when asked", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(systemOneAnswers("jev-latest")));

    await evaluateNativeDecisions([REFUND, TEAM, SEVERITY], {
      provider: "typesafe",
      apiKey: KEY,
      fetch,
      longContext: true,
    });

    expect(sent[0]?.headers.get("typesafe-danger-zone-long-context")).toBe("true");
    expect(sent[0]?.headers.get("typesafe-danger-zone-images")).toBeNull();
  });

  it("puts Baseten's images in a conversation state after the text", async () => {
    const { fetch, sent } = scriptedFetch(
      jsonResponse(systemOneAnswers("decision-models/baseten-bison-latest")),
    );

    await evaluateNativeDecisions([REFUND], {
      provider: "baseten",
      apiKey: KEY,
      fetch,
      images: [PNG],
    });

    expect(sent[0]?.body.state).toEqual({
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: TICKET },
            { type: "image_url", image_url: { url: PNG } },
          ],
        },
      ],
    });
  });

  it("puts Perplexity's images as image_url parts of an array state", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(systemOneAnswers("pplx-decider-latest")));

    await evaluateNativeDecisions([REFUND], {
      provider: "perplexity",
      apiKey: KEY,
      fetch,
      images: [PNG],
    });

    expect(sent[0]?.body.state).toEqual([TICKET, { type: "image_url", image_url: { url: PNG } }]);
  });

  it("sends HeyGen's images as named base64 assets", async () => {
    const answer = { data: systemOneAnswers("heygen-decision-1-turbo") };
    const { fetch, sent } = scriptedFetch(jsonResponse(answer));

    await evaluateNativeDecisions([REFUND], {
      provider: "heygen",
      apiKey: KEY,
      fetch,
      images: [PNG],
    });

    expect(sent[0]?.body.assets).toEqual({
      images: { image_1: { type: "base64", media_type: "image/png", data: PNG_BASE64 } },
    });
  });

  it("names Parallel's model mode and reads an answer that echoes mode, not model", async () => {
    const { model: _model, ...answer } = systemOneAnswers("fast");
    const { fetch, sent } = scriptedFetch(
      jsonResponse({ ...answer, mode: "fast", decision_id: "dec_1", citations: [] }),
    );

    const outcomes = await evaluateNativeDecisions([REFUND, TEAM, SEVERITY], {
      provider: "parallel",
      apiKey: KEY,
      fetch,
    });

    expect(sent[0]?.url).toBe("https://api.parallel.ai/v1/decisions");
    expect(sent[0]?.headers.get("x-api-key")).toBe(KEY);
    expect(sent[0]?.body.mode).toBe("fast");
    expect(sent[0]?.body.model).toBeUndefined();
    expect(results(outcomes).map((result) => result.model)).toEqual(["fast", "fast", "fast"]);
  });

  it("refuses images for Parallel, which reads none", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(systemOneAnswers("fast")));

    const error = await rejectionOf(
      evaluateNativeDecision(REFUND, { provider: "parallel", apiKey: KEY, fetch, images: [PNG] }),
    );

    expect(error).toBeInstanceOf(DecisionRequestError);
    expect(sent).toHaveLength(0);
  });

  it("wraps ScaleDown's state as text plus one document, and describes bare choice labels", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(systemOneAnswers("classify-1")));
    const bare: ChoiceDecisionQuestion = { ...TEAM, options: ["billing", "technical"] };

    await evaluateNativeDecisions([REFUND, bare], {
      provider: "scaledown",
      apiKey: KEY,
      fetch,
      images: [PNG],
    });

    expect(sent[0]?.url).toBe("https://api.scaledown.ai/v1/scaledown");
    expect(sent[0]?.body.state).toEqual({
      text: TICKET,
      document: PNG_BASE64,
      document_mime_type: "image/png",
    });
    expect((sent[0]?.body.questions as Record<string, unknown>).q1).toEqual({
      type: "choice",
      instructions: TEAM.question,
      criteria: { billing: "billing", technical: "technical" },
    });
  });

  it("reports a HeyGen body without its data envelope as invalid", async () => {
    const { fetch } = scriptedFetch(jsonResponse({ unexpected: true }));

    const error = await rejectionOf(
      evaluateNativeDecision(REFUND, { provider: "heygen", apiKey: KEY, fetch }),
    );

    expect(error).toBeInstanceOf(NativeDecisionError);
    expect((error as NativeDecisionError).reason).toBe("invalid_response");
  });
});

describe("OpenAI Decisions and the AI Gateway", () => {
  // The AI SDK's OpenAI decision fixture, with its question names replaced by q0, q1, q2.
  const openAiResponse = {
    model: "gpt-6-luna",
    answers: [
      { type: "predicate", name: "q0", probability: 0.99 },
      {
        type: "choice",
        name: "q1",
        choice: "billing",
        probabilities: [
          { value: "billing", probability: 1.0 },
          { value: "technical", probability: 0.0 },
        ],
        confidence: 1.0,
      },
      {
        type: "score",
        name: "q2",
        score: 1.0,
        probabilities: [
          { value: 0, label: "0", probability: 0.0 },
          { value: 1, label: "1", probability: 1.0 },
        ],
        confidence: 1.0,
      },
    ],
    usage: { input_tokens: 387, output_tokens: 3, total_tokens: 390 },
  };

  it.each([
    ["openai", "https://api.openai.com/v1/decisions", "gpt-6-luna"],
    ["gateway", "https://ai-gateway.vercel.sh/v1/decisions", "openai/gpt-6-luna-decisions"],
  ] as const)("posts %s's question array to %s", async (provider, url, model) => {
    const { fetch, sent } = scriptedFetch(jsonResponse(openAiResponse));

    const outcomes = await evaluateNativeDecisions([REFUND, TEAM, SEVERITY], {
      provider,
      apiKey: KEY,
      fetch,
    });

    expect(sent[0]?.url).toBe(url);
    expect(sent[0]?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(sent[0]?.body).toEqual({
      model,
      input: TICKET,
      questions: [
        { type: "predicate", name: "q0", instructions: REFUND.question },
        {
          type: "choice",
          name: "q1",
          instructions: TEAM.question,
          choices: [
            { value: "billing", description: "Payments, invoices and refunds." },
            { value: "technical", description: "Bugs and outages." },
          ],
        },
        {
          type: "score",
          name: "q2",
          instructions: SEVERITY.question,
          levels: [
            { label: "0", description: "0" },
            { label: "1", description: "1" },
          ],
        },
      ],
    });
    expect(results(outcomes).map((result) => result.value)).toEqual([true, "billing", 1]);
    expect(results(outcomes)[0]?.estimate).toEqual({ kind: "boolean", probabilityTrue: 0.99 });
    expect(results(outcomes)[0]?.usage).toEqual({ inputTokens: 387, outputTokens: 3 });
  });

  it("sends an object state and images as one user message", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(openAiResponse));
    const context = { subject: "Charged twice" };

    await evaluateNativeDecisions(
      [
        { ...REFUND, context },
        { ...TEAM, context },
        { ...SEVERITY, context },
      ],
      { provider: "openai", apiKey: KEY, fetch, images: [PNG] },
    );

    expect(sent[0]?.body.input).toEqual([
      {
        role: "user",
        content: [
          { type: "input_json", data: context },
          { type: "input_image", image_url: PNG },
        ],
      },
    ]);
  });

  it("turns a named refusal into that question's refusal", async () => {
    const { fetch } = scriptedFetch(
      jsonResponse({ ...openAiResponse, answers: [{ type: "refusal", name: "q0" }] }),
    );

    const error = await rejectionOf(
      evaluateNativeDecision(REFUND, { provider: "openai", apiKey: KEY, fetch }),
    );

    expect(error).toBeInstanceOf(NativeDecisionError);
    expect((error as NativeDecisionError).reason).toBe("refused");
  });

  it("treats an answer named twice as no answer", async () => {
    const twice = [openAiResponse.answers[0], openAiResponse.answers[0]];
    const { fetch } = scriptedFetch(jsonResponse({ ...openAiResponse, answers: twice }));

    const error = await rejectionOf(
      evaluateNativeDecision(REFUND, { provider: "openai", apiKey: KEY, fetch }),
    );

    expect((error as NativeDecisionError).reason).toBe("invalid_response");
  });
});

describe("Google and Vertex AI", () => {
  const googleResponse = {
    answers: {
      q0: { type: "noul", noul: 0.3624, confidence: 0.6375 },
      q1: { type: "choice", choice: "billing", probabilities: { billing: 0.8, technical: 0.2 } },
    },
    usage: { total_input_tokens: 64, total_output_tokens: 0, total_tokens: 64 },
  };

  it("posts the Gemini body with x-goog-api-key and fills in the model it asked for", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(googleResponse));

    const outcomes = await evaluateNativeDecisions([REFUND, TEAM], {
      provider: "google",
      apiKey: KEY,
      fetch,
      images: [PNG],
    });

    expect(sent[0]?.url).toBe("https://generativelanguage.googleapis.com/v1beta/decisions");
    expect(sent[0]?.headers.get("x-goog-api-key")).toBe(KEY);
    expect(sent[0]?.body).toEqual({
      model: "gemini-decision-2",
      input: [
        { type: "text", text: TICKET },
        { type: "image", mime_type: "image/png", data: PNG_BASE64 },
      ],
      questions: {
        q0: { type: "noul", instructions: REFUND.question },
        q1: { type: "choice", instructions: TEAM.question, criteria: TEAM.options },
      },
    });
    const [refund, team] = results(outcomes);
    expect(refund?.value).toBe(false);
    expect(refund?.estimate).toEqual({
      kind: "boolean",
      probabilityTrue: 0.3624,
      confidence: 0.6375,
    });
    expect(refund?.model).toBe("gemini-decision-2");
    expect(team?.value).toBe("billing");
    expect(refund?.usage).toEqual({ inputTokens: 64, outputTokens: 0 });
  });

  it("refuses every question of a request Google blocked for safety", async () => {
    const blocked = {
      answers: {},
      usage: googleResponse.usage,
      prompt_feedback: { block_reason: "SAFETY" },
    };
    const { fetch } = scriptedFetch(jsonResponse(blocked));

    const outcomes = await evaluateNativeDecisions([REFUND, TEAM], {
      provider: "google",
      apiKey: KEY,
      fetch,
    });

    expect(
      outcomes.map((outcome) => !outcome.ok && (outcome.error as NativeDecisionError).reason),
    ).toEqual(["refused", "refused"]);
  });

  it("posts to the project's Vertex endpoint with the access token as a bearer", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(googleResponse));

    await evaluateNativeDecisions([REFUND, TEAM], {
      provider: "vertex",
      apiKey: KEY,
      fetch,
      project: "my-project-1",
      location: "eu",
    });

    expect(sent[0]?.url).toBe(
      "https://aiplatform.eu.rep.googleapis.com/v1beta1/projects/my-project-1/locations/eu/decisions",
    );
    expect(sent[0]?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
  });

  it("uses the global Vertex host and the project from the environment by default", async () => {
    vi.stubEnv("GOOGLE_VERTEX_PROJECT", "env-project-2");
    vi.stubEnv("GOOGLE_VERTEX_LOCATION", "");
    const { fetch, sent } = scriptedFetch(jsonResponse(googleResponse));

    await evaluateNativeDecisions([REFUND, TEAM], { provider: "vertex", apiKey: KEY, fetch });

    expect(sent[0]?.url).toBe(
      "https://aiplatform.googleapis.com/v1beta1/projects/env-project-2/locations/global/decisions",
    );
  });

  it("refuses Vertex without a project, and a project option on another provider", async () => {
    vi.stubEnv("GOOGLE_VERTEX_PROJECT", "");
    const { fetch, sent } = scriptedFetch(jsonResponse(googleResponse));

    const missing = await rejectionOf(
      evaluateNativeDecision(REFUND, { provider: "vertex", apiKey: KEY, fetch }),
    );
    const misplaced = await rejectionOf(
      evaluateNativeDecision(REFUND, {
        provider: "google",
        apiKey: KEY,
        fetch,
        project: "p-12345",
      }),
    );

    expect(missing).toBeInstanceOf(DecisionRequestError);
    expect((missing as Error).message).toContain("GOOGLE_VERTEX_PROJECT");
    expect(misplaced).toBeInstanceOf(DecisionRequestError);
    expect(sent).toHaveLength(0);
  });
});

describe("box questions", () => {
  const box = { top: 0.1, bottom: 0.4, left: 0.2, right: 0.6 };

  it("asks TypeSafe for a box over an image and returns the rectangle", async () => {
    const { fetch, sent } = scriptedFetch(
      jsonResponse({
        model: "jev-latest",
        answers: { q0: { type: "box", box, confidence: 0.82 } },
        usage: { input_tokens: 900, output_tokens: 0 },
      }),
    );

    const result = await evaluateNativeDecision(LOGO, {
      provider: "typesafe",
      apiKey: KEY,
      fetch,
      images: [PNG],
    });

    expect((sent[0]?.body.questions as Record<string, unknown>).q0).toEqual({
      type: "box",
      instructions: LOGO.question,
    });
    expect(result.value).toEqual(box);
    expect(result.estimate).toEqual({ kind: "box", box, confidence: 0.82 });
  });

  it.each([
    ["an inverted box", { top: 0.5, bottom: 0.4, left: 0.2, right: 0.6 }],
    ["an edge past the image", { top: 0.1, bottom: 1.4, left: 0.2, right: 0.6 }],
    ["a missing edge", { top: 0.1, bottom: 0.4, left: 0.2 }],
  ])("rejects %s as an invalid response", async (_name, rectangle) => {
    const { fetch } = scriptedFetch(
      jsonResponse({
        model: "jev-latest",
        answers: { q0: { type: "box", box: rectangle } },
        usage: { input_tokens: 900, output_tokens: 0 },
      }),
    );

    const error = await rejectionOf(
      evaluateNativeDecision(LOGO, { provider: "typesafe", apiKey: KEY, fetch, images: [PNG] }),
    );

    expect((error as NativeDecisionError).reason).toBe("invalid_response");
  });

  it("refuses a box without images before any request", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse({}));

    const error = await rejectionOf(
      evaluateNativeDecision(LOGO, { provider: "typesafe", apiKey: KEY, fetch }),
    );

    expect(error).toBeInstanceOf(DecisionRequestError);
    expect(sent).toHaveLength(0);
  });

  it("refuses a box on a provider that does not answer one", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse({}));

    const error = await rejectionOf(
      evaluateNativeDecision(LOGO, { provider: "openai", apiKey: KEY, fetch, images: [PNG] }),
    );

    expect(error).toBeInstanceOf(NativeUnsupportedQuestionError);
    expect((error as NativeUnsupportedQuestionError).reason).toBe("box_not_supported");
    expect(sent).toHaveLength(0);
  });

  it("refuses a box on a chat model, which reads no image", async () => {
    const error = await rejectionOf(
      evaluateDecisionWith(LOGO, { model: "openai/gpt-5-mini" }, NO_AGENT),
    );

    expect(error).toBeInstanceOf(DecisionRequestError);
    expect((error as Error).message).toContain("box");
  });

  it("asks Liquid for a box over exactly one image and reads found", async () => {
    const { fetch } = scriptedFetch(
      jsonResponse({
        model: "d1.2",
        answers: { q0: { type: "box", box, found: 0.97 } },
        usage: { input_tokens: 700, output_tokens: 0 },
      }),
    );

    const result = await evaluateLiquidDecision(LOGO, {
      model: "d1.2",
      apiKey: KEY,
      fetch,
      images: [PNG],
    });

    expect(result.value).toEqual(box);
    expect(result.estimate).toEqual({ kind: "box", box, found: 0.97 });
  });

  it("reports Liquid's box: null as a refusal: the target is not in the image", async () => {
    const { fetch } = scriptedFetch(
      jsonResponse({
        model: "d1.2",
        answers: { q0: { type: "box", box: null, found: 0.04 } },
        usage: { input_tokens: 700, output_tokens: 0 },
      }),
    );

    const error = await rejectionOf(
      evaluateLiquidDecision(LOGO, { model: "d1.2", apiKey: KEY, fetch, images: [PNG] }),
    );

    expect(error).toBeInstanceOf(LiquidDecisionError);
    expect((error as LiquidDecisionError).reason).toBe("refused");
  });

  it("refuses a Liquid box over two images before any request", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse({}));

    const error = await rejectionOf(
      evaluateLiquidDecision(LOGO, { model: "d1.2", apiKey: KEY, fetch, images: [PNG, PNG] }),
    );

    expect(error).toBeInstanceOf(DecisionRequestError);
    expect(sent).toHaveLength(0);
  });
});
