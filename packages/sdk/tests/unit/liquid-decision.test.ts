/**
 * `evaluateLiquidDecision` and `evaluateLiquidDecisions` against Liquid AI's `/systemone` endpoint.
 *
 * No Liquid API key exists on the machine that wrote this, so nothing here reached Liquid: a fake
 * `fetch` checks the request the SDK builds and answers with a documented response. Sources:
 *
 * - Liquid, https://docs.liquid.ai/lfm/models/d1.md (read 2026-12-03): the endpoint, the bearer key,
 *   the request fields, and the responses of "Your First Call" (noul 0.989, 54 input tokens),
 *   "Choice" (the billing distribution) and "Combining Question Types" (is_bug / team / urgency).
 *   Liquid names questions freely; the SDK names them `q0`, `q1`, ..., so the fixtures below are
 *   those responses with the question names replaced, every value kept.
 * - OpenClaw `src/decisions/systemone-codec.test.ts` and `extensions/liquid-ai/decision-provider.test.ts`:
 *   the `{ "type": "refusal" }` answer and the malformed responses that must be refused.
 */

import { describe, expect, it } from "vitest";

import { DecisionRequestError } from "../../src/decision-evaluation.js";
import { AuthenticationError } from "../../src/errors.js";
import {
  estimateLiquidNumber,
  evaluateLiquidDecision,
  evaluateLiquidDecisions,
} from "../../src/liquid-decision.js";
import {
  LiquidDecisionError,
  LiquidUnsupportedQuestionError,
} from "../../src/liquid-decision-errors.js";
import type {
  BooleanDecisionQuestion,
  ChoiceDecisionQuestion,
  DecisionQuestion,
  ScoreDecisionQuestion,
} from "../../src/types/decision.js";
import type {
  LiquidDecisionsOptions,
  LiquidNumberQuestion,
} from "../../src/types/liquid-decision.js";
import { dataUrl, jpegHeader, pngHeader, webpLosslessHeader } from "../helpers/image-headers.js";

const ENDPOINT = "https://api.liquid.ai/decisions/v1/systemone";
const KEY = "liquid_example_not_real";

interface Sent {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

/** A `fetch` that records each request and answers with the next scripted response. */
function scripted(...responses: Array<() => Response>) {
  const sent: Sent[] = [];
  const fake: typeof fetch = async (input, init) => {
    sent.push({
      url: String(input),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    });
    const next = responses[Math.min(sent.length - 1, responses.length - 1)];
    if (next === undefined) throw new Error("no scripted response");
    return next();
  };
  return { fetch: fake, sent };
}

function json(body: unknown, status = 200): () => Response {
  return () =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function options(
  fake: typeof fetch,
  extra: Partial<LiquidDecisionsOptions> = {},
): LiquidDecisionsOptions {
  return { model: "d1.2", apiKey: KEY, fetch: fake, ...extra };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("the promise resolved");
}

// "Your First Call".
const COMPLAINT =
  "I have been waiting over three weeks for my order and nobody has responded to my emails. This is completely unacceptable.";
const IS_COMPLAINT: BooleanDecisionQuestion = {
  kind: "boolean",
  question: "Is this message a complaint from the customer?",
  context: COMPLAINT,
};
const FIRST_CALL_RESPONSE = {
  model: "d1.2",
  answers: { q0: { type: "noul", noul: 0.989 } },
  usage: { input_tokens: 54, output_tokens: 0 },
};

// "Choice".
const INTENT: ChoiceDecisionQuestion<"billing" | "technical" | "shipping" | "returns" | "account"> =
  {
    kind: "choice",
    question: "What is the primary topic of this customer inquiry?",
    context:
      "Hi, I was charged twice for my subscription last month. The amounts are $29.99 on March 3rd and again on March 5th. Can you refund the duplicate charge?",
    options: {
      billing: "Questions about charges, invoices, refunds, or payment methods",
      technical: "Bug reports, feature requests, or how-to questions about the product",
      shipping: "Order status, delivery tracking, or shipping address changes",
      returns: "Return requests, exchanges, or product condition issues",
      account: "Login issues, profile updates, or subscription management",
    },
  };
const INTENT_ANSWER = {
  type: "choice",
  choice: "billing",
  probabilities: {
    billing: 0.97,
    account: 0.022,
    returns: 0.0033,
    technical: 0.0026,
    shipping: 0.0021,
  },
  confidence: 0.962,
};

// "Combining Question Types".
const TICKET = {
  message:
    "The checkout page crashes with a white screen whenever I try to apply a promo code. I've tried three different browsers. This is blocking a $4,200 order for our team and we need to place it before our procurement window closes on Friday.",
  account: { plan: "enterprise", arr: 52000, customer_since: "2022-03-15" },
};
const IS_BUG: BooleanDecisionQuestion = {
  kind: "boolean",
  question:
    "Is the customer reporting a software bug (as opposed to a usage question, feature request, or account issue)?",
  context: TICKET,
};
const TEAM: ChoiceDecisionQuestion<"billing" | "engineering" | "frontend" | "account"> = {
  kind: "choice",
  question: "Which team should handle this ticket?",
  context: TICKET,
  options: {
    billing: "Billing, invoicing, charges, and payment method issues",
    engineering: "Software bugs, crashes, and technical malfunctions",
    frontend: "UI/UX issues, display problems, and browser-specific bugs",
    account: "Account setup, permissions, plan changes, and access issues",
  },
};
const URGENCY: ScoreDecisionQuestion = {
  kind: "score",
  question:
    "How urgent is this ticket? Consider business impact, time sensitivity, and customer tier.",
  instructions:
    "0: Low, no immediate impact, standard queue. 1: Medium, some business impact, handle within 24 hours. 2: High, significant business impact or time-sensitive, handle within 4 hours.",
  context: TICKET,
  min: 0,
  max: 2,
  integer: true,
};
const COMBINED_RESPONSE = {
  model: "d1.2",
  answers: {
    q0: { type: "noul", noul: 0.974 },
    q1: {
      type: "choice",
      choice: "engineering",
      probabilities: { engineering: 0.75, frontend: 0.22, billing: 0.03, account: 0.005 },
      confidence: 0.66,
    },
    q2: {
      type: "score",
      score: 1.954,
      confidence: 0.931,
      probabilities: { "0": 0.006, "1": 0.033, "2": 0.961 },
      legend: { "0": "Low", "1": "Medium", "2": "High" },
    },
  },
  usage: { input_tokens: 412, output_tokens: 0 },
};

describe("evaluateLiquidDecision: one question", () => {
  it("posts the documented first call to /systemone with the bearer key", async () => {
    const { fetch, sent } = scripted(json(FIRST_CALL_RESPONSE));

    await evaluateLiquidDecision(IS_COMPLAINT, options(fetch));

    expect(sent[0]?.url).toBe(ENDPOINT);
    expect(sent[0]?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(sent[0]?.body).toEqual({
      model: "d1.2",
      state: COMPLAINT,
      questions: { q0: { type: "noul", instructions: IS_COMPLAINT.question } },
    });
  });

  it("answers a boolean true when Liquid's probability of yes reaches the default 0.5", async () => {
    const { fetch } = scripted(json(FIRST_CALL_RESPONSE));

    const result = await evaluateLiquidDecision(IS_COMPLAINT, options(fetch));

    expect(result).toMatchObject({
      kind: "boolean",
      value: true,
      model: "d1.2",
      estimate: { kind: "boolean", probabilityTrue: 0.989 },
      usage: { inputTokens: 54, outputTokens: 0 },
      booleanThreshold: 0.5,
    });
  });

  it("answers a boolean false when the probability stays under the caller's threshold", async () => {
    const { fetch } = scripted(json(FIRST_CALL_RESPONSE));

    const result = await evaluateLiquidDecision(
      IS_COMPLAINT,
      options(fetch, { booleanThreshold: 0.995 }),
    );

    expect(result.value).toBe(false);
  });

  it("answers a choice with Liquid's selected option and its full distribution", async () => {
    const { fetch, sent } = scripted(
      json({
        model: "d1.2",
        answers: { q0: INTENT_ANSWER },
        usage: { input_tokens: 120, output_tokens: 0 },
      }),
    );

    const result = await evaluateLiquidDecision(INTENT, options(fetch));

    expect(sent[0]?.body.questions).toEqual({
      q0: { type: "choice", instructions: INTENT.question, criteria: INTENT.options },
    });
    expect(result.value).toBe("billing");
    expect(result.estimate).toEqual({
      kind: "choice",
      probabilities: INTENT_ANSWER.probabilities,
      confidence: 0.962,
    });
  });

  it("sends options given as a label array as criteria with null descriptions", async () => {
    const { fetch, sent } = scripted(
      json({
        model: "d1.2",
        answers: {
          q0: {
            type: "choice",
            choice: "yes",
            probabilities: { yes: 0.9, no: 0.1 },
            confidence: 0.8,
          },
        },
        usage: { input_tokens: 10, output_tokens: 0 },
      }),
    );

    await evaluateLiquidDecision(
      { kind: "choice", question: "Approve?", context: "ok", options: ["yes", "no"] },
      options(fetch),
    );

    expect(sent[0]?.body.questions).toEqual({
      q0: { type: "choice", instructions: "Approve?", criteria: { yes: null, no: null } },
    });
  });

  it("answers an integer score with Liquid's weighted position rounded onto the scale", async () => {
    const { fetch, sent } = scripted(
      json({
        model: "d1.2",
        answers: { q0: COMBINED_RESPONSE.answers.q2 },
        usage: { input_tokens: 90, output_tokens: 0 },
      }),
    );

    const result = await evaluateLiquidDecision({ ...URGENCY, min: 1, max: 3 }, options(fetch));

    expect((sent[0]?.body.questions as Record<string, unknown>).q0).toEqual({
      type: "score",
      instructions: `${URGENCY.question}\n\n${URGENCY.instructions}`,
      criteria: ["1", "2", "3"],
    });
    expect(result.value).toBe(3);
    expect(result.estimate).toEqual({
      kind: "score",
      position: 1.954,
      probabilities: [0.006, 0.033, 0.961],
      confidence: 0.931,
    });
  });

  it("sends a JSON object context as Liquid's structured state", async () => {
    const { fetch, sent } = scripted(
      json({ ...COMBINED_RESPONSE, answers: { q0: COMBINED_RESPONSE.answers.q0 } }),
    );

    await evaluateLiquidDecision(IS_BUG, options(fetch));

    expect(sent[0]?.body.state).toEqual(TICKET);
  });

  it("sends the images every question sees in the top-level images array", async () => {
    const image = dataUrl("image/png", pngHeader(64, 64));
    const { fetch, sent } = scripted(json(FIRST_CALL_RESPONSE));

    await evaluateLiquidDecision(IS_COMPLAINT, options(fetch, { images: [image] }));

    expect(sent[0]?.body.images).toEqual([image]);
  });
});

describe("evaluateLiquidDecision: refused before any request", () => {
  it("refuses a score question without integer: true as unsupported", async () => {
    const { fetch, sent } = scripted(json(FIRST_CALL_RESPONSE));

    const error = await rejection(
      evaluateLiquidDecision({ ...URGENCY, integer: false }, options(fetch)),
    );

    expect(error).toBeInstanceOf(LiquidUnsupportedQuestionError);
    expect((error as LiquidUnsupportedQuestionError).reason).toBe("score_not_integer");
    expect(sent).toHaveLength(0);
  });

  it("refuses an invalid question with DecisionRequestError", async () => {
    const { fetch, sent } = scripted(json(FIRST_CALL_RESPONSE));

    const error = await rejection(
      evaluateLiquidDecision(
        { kind: "choice", question: "Which?", options: ["only"] },
        options(fetch),
      ),
    );

    expect(error).toBeInstanceOf(DecisionRequestError);
    expect(sent).toHaveLength(0);
  });

  it("refuses a remote image URL, which Liquid does not fetch", async () => {
    const { fetch, sent } = scripted(json(FIRST_CALL_RESPONSE));

    const error = await rejection(
      evaluateLiquidDecision(
        IS_COMPLAINT,
        options(fetch, { images: ["https://example.com/a.png"] }),
      ),
    );

    expect(error).toBeInstanceOf(DecisionRequestError);
    expect((error as DecisionRequestError).message).toContain("images[0]");
    expect(sent).toHaveLength(0);
  });

  it("refuses an image whose longer side is over 100 times the shorter, before any request", async () => {
    const { fetch, sent } = scripted(json(FIRST_CALL_RESPONSE));
    const images = [
      dataUrl("image/png", pngHeader(64, 64)),
      dataUrl("image/webp", webpLosslessHeader(4000, 39)),
    ];

    const error = await rejection(evaluateLiquidDecision(IS_COMPLAINT, options(fetch, { images })));

    expect(error).toBeInstanceOf(DecisionRequestError);
    expect((error as DecisionRequestError).message).toContain("images[1]");
    expect((error as DecisionRequestError).message).toContain("100");
    expect(sent).toHaveLength(0);
  });

  it("refuses images over 10,000 patches of 32 x 32 pixels in all, before any request", async () => {
    const { fetch, sent } = scripted(json(FIRST_CALL_RESPONSE));
    // 100 x 50 patches each, 10,000 together, and one more column of patches tips it over.
    const images = [
      dataUrl("image/png", pngHeader(3200, 1600)),
      dataUrl("image/jpeg", jpegHeader(3201, 1600)),
    ];

    const error = await rejection(evaluateLiquidDecision(IS_COMPLAINT, options(fetch, { images })));

    expect(error).toBeInstanceOf(DecisionRequestError);
    expect((error as DecisionRequestError).message).toContain("10050");
    expect(sent).toHaveLength(0);
  });

  it("sends images of exactly 10,000 patches", async () => {
    const { fetch, sent } = scripted(json(FIRST_CALL_RESPONSE));
    const images = [
      dataUrl("image/png", pngHeader(3200, 1600)),
      dataUrl("image/jpeg", jpegHeader(3200, 1600)),
    ];

    await evaluateLiquidDecision(IS_COMPLAINT, options(fetch, { images }));

    expect(sent[0]?.body.images).toEqual(images);
  });

  it("refuses an image whose bytes are not the PNG, JPEG or WebP it claims, before any request", async () => {
    const { fetch, sent } = scripted(json(FIRST_CALL_RESPONSE));

    const error = await rejection(
      evaluateLiquidDecision(
        IS_COMPLAINT,
        options(fetch, { images: ["data:image/png;base64,AA=="] }),
      ),
    );

    expect(error).toBeInstanceOf(DecisionRequestError);
    expect((error as DecisionRequestError).message).toContain("images[0]");
    expect(sent).toHaveLength(0);
  });

  it("refuses a body of 4.5 MB or more, Liquid's documented limit", async () => {
    const { fetch, sent } = scripted(json(FIRST_CALL_RESPONSE));

    const error = await rejection(
      evaluateLiquidDecision({ ...IS_COMPLAINT, context: "x".repeat(4_500_000) }, options(fetch)),
    );

    expect(error).toBeInstanceOf(DecisionRequestError);
    expect((error as DecisionRequestError).message).toContain("4500000");
    expect(sent).toHaveLength(0);
  });

  it("fails with liquid_missing_api_key when no key is passed or set", async () => {
    const saved = [process.env.LIQUID_API_KEY, process.env.LIQUIDAI_API_KEY];
    delete process.env.LIQUID_API_KEY;
    delete process.env.LIQUIDAI_API_KEY;
    const { fetch, sent } = scripted(json(FIRST_CALL_RESPONSE));
    try {
      const error = await rejection(evaluateLiquidDecision(IS_COMPLAINT, { model: "d1.2", fetch }));

      expect(error).toBeInstanceOf(AuthenticationError);
      expect((error as AuthenticationError).code).toBe("liquid_missing_api_key");
      expect(sent).toHaveLength(0);
    } finally {
      if (saved[0] !== undefined) process.env.LIQUID_API_KEY = saved[0];
      if (saved[1] !== undefined) process.env.LIQUIDAI_API_KEY = saved[1];
    }
  });

  it("reads the key from LIQUID_API_KEY, the variable Liquid documents", async () => {
    const saved = process.env.LIQUID_API_KEY;
    process.env.LIQUID_API_KEY = "liquid_from_environment";
    const { fetch, sent } = scripted(json(FIRST_CALL_RESPONSE));
    try {
      await evaluateLiquidDecision(IS_COMPLAINT, { model: "d1.2", fetch });

      expect(sent[0]?.headers.get("authorization")).toBe("Bearer liquid_from_environment");
    } finally {
      if (saved === undefined) delete process.env.LIQUID_API_KEY;
      else process.env.LIQUID_API_KEY = saved;
    }
  });

  it("rejects as cancelled without a request when the signal is already aborted", async () => {
    const { fetch, sent } = scripted(json(FIRST_CALL_RESPONSE));
    const controller = new AbortController();
    controller.abort();

    const error = await rejection(
      evaluateLiquidDecision(IS_COMPLAINT, options(fetch, { signal: controller.signal })),
    );

    expect((error as LiquidDecisionError).code).toBe("liquid_decision_cancelled");
    expect(sent).toHaveLength(0);
  });
});

describe("evaluateLiquidDecision: failures Liquid reports", () => {
  it("fails with a non-retryable http_status error on 422, the status Liquid documents for an unsupported question", async () => {
    const { fetch } = scripted(json({ detail: "unsupported question type" }, 422));

    const error = await rejection(evaluateLiquidDecision(IS_COMPLAINT, options(fetch)));

    expect(error).toBeInstanceOf(LiquidDecisionError);
    expect(error).toMatchObject({ reason: "http_status", statusCode: 422, isRetryable: false });
  });

  it("marks a 429 as retryable", async () => {
    const { fetch } = scripted(json({ detail: "rate limited" }, 429));

    const error = await rejection(evaluateLiquidDecision(IS_COMPLAINT, options(fetch)));

    expect(error).toMatchObject({ reason: "http_status", statusCode: 429, isRetryable: true });
  });

  it("masks the API key when an error body repeats it", async () => {
    const { fetch } = scripted(json({ detail: `bad key ${KEY}` }, 401));

    const error = (await rejection(
      evaluateLiquidDecision(IS_COMPLAINT, options(fetch)),
    )) as LiquidDecisionError;

    expect(error.body).not.toContain(KEY);
    expect(error.message).not.toContain(KEY);
  });

  it("discards a successful body that repeats the API key", async () => {
    const { fetch } = scripted(json({ ...FIRST_CALL_RESPONSE, model: KEY }));

    const error = (await rejection(
      evaluateLiquidDecision(IS_COMPLAINT, options(fetch)),
    )) as LiquidDecisionError;

    expect(error.reason).toBe("invalid_response");
    expect(error.body).toBeUndefined();
  });

  it.each([
    ["no answers", { ...FIRST_CALL_RESPONSE, answers: {} }],
    [
      "negative input tokens",
      { ...FIRST_CALL_RESPONSE, usage: { input_tokens: -1, output_tokens: 0 } },
    ],
    [
      "a probability above 1",
      { ...FIRST_CALL_RESPONSE, answers: { q0: { type: "noul", noul: 1.2 } } },
    ],
    [
      "an answer of the wrong kind",
      { ...FIRST_CALL_RESPONSE, answers: { q0: { type: "score", score: 1 } } },
    ],
  ])("fails with invalid_response on %s", async (_case, body) => {
    const { fetch } = scripted(json(body));

    const error = await rejection(evaluateLiquidDecision(IS_COMPLAINT, options(fetch)));

    expect(error).toMatchObject({
      reason: "invalid_response",
      code: "liquid_decision_invalid_response",
    });
  });

  it.each([
    ["a choice outside the options", { ...INTENT_ANSWER, choice: "legal" }],
    ["a distribution missing an option", { ...INTENT_ANSWER, probabilities: { billing: 1 } }],
    ["a confidence above 1", { ...INTENT_ANSWER, confidence: 1.1 }],
  ])("fails with invalid_response on %s", async (_case, answer) => {
    const { fetch } = scripted(json({ ...FIRST_CALL_RESPONSE, answers: { q0: answer } }));

    const error = await rejection(evaluateLiquidDecision(INTENT, options(fetch)));

    expect(error).toMatchObject({ reason: "invalid_response" });
  });

  it.each([
    { "0": 1 },
    { "0": 0.3, "2": 0.7 },
    { "0": 0.3, "1": 0.7, "2": 0 },
  ])("fails with invalid_response on misindexed score probabilities %j", async (probabilities) => {
    const answer = { type: "score", score: 0.7, probabilities, confidence: 0.2 };
    const { fetch } = scripted(json({ ...FIRST_CALL_RESPONSE, answers: { q0: answer } }));

    const error = await rejection(
      evaluateLiquidDecision({ ...URGENCY, min: 0, max: 1 }, options(fetch)),
    );

    expect(error).toMatchObject({ reason: "invalid_response" });
  });

  it("fails with liquid_decision_refused when Liquid refuses the question", async () => {
    const { fetch } = scripted(
      json({ ...FIRST_CALL_RESPONSE, answers: { q0: { type: "refusal" } } }),
    );

    const error = await rejection(evaluateLiquidDecision(IS_COMPLAINT, options(fetch)));

    expect(error).toMatchObject({
      reason: "refused",
      code: "liquid_decision_refused",
      isRetryable: false,
    });
  });

  it("fails with a retryable network error when the request does not reach Liquid", async () => {
    const fetch: typeof globalThis.fetch = async () => {
      throw new TypeError("fetch failed");
    };

    const error = await rejection(evaluateLiquidDecision(IS_COMPLAINT, options(fetch)));

    expect(error).toMatchObject({ reason: "network", isRetryable: true });
  });
});

describe("evaluateLiquidDecisions: many questions", () => {
  it("asks questions that share a context in one request, as Liquid's combined example does", async () => {
    const { fetch, sent } = scripted(json(COMBINED_RESPONSE));

    await evaluateLiquidDecisions([IS_BUG, TEAM, URGENCY], options(fetch));

    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toEqual({
      model: "d1.2",
      state: TICKET,
      questions: {
        q0: { type: "noul", instructions: IS_BUG.question },
        q1: { type: "choice", instructions: TEAM.question, criteria: TEAM.options },
        q2: {
          type: "score",
          instructions: `${URGENCY.question}\n\n${URGENCY.instructions}`,
          criteria: ["0", "1", "2"],
        },
      },
    });
  });

  it("returns one outcome per question in input order", async () => {
    const { fetch } = scripted(json(COMBINED_RESPONSE));

    const outcomes = await evaluateLiquidDecisions([IS_BUG, TEAM, URGENCY], options(fetch));

    expect(outcomes.map((outcome) => (outcome.ok ? outcome.result.value : outcome.error))).toEqual([
      true,
      "engineering",
      2,
    ]);
  });

  it("sends one request per distinct context", async () => {
    const { fetch, sent } = scripted(json(FIRST_CALL_RESPONSE));

    await evaluateLiquidDecisions(
      [IS_COMPLAINT, { ...IS_COMPLAINT, context: "Thanks, all good." }],
      options(fetch),
    );

    expect(sent.map((request) => request.body.state)).toEqual([COMPLAINT, "Thanks, all good."]);
  });

  it("splits a context with more than 128 questions across requests, Liquid's per-call limit", async () => {
    const questions = Array.from({ length: 130 }, () => IS_COMPLAINT);
    const answers = (count: number) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, i) => [`q${i}`, { type: "noul", noul: 0.9 }]),
      );
    const { fetch, sent } = scripted(
      json({ ...FIRST_CALL_RESPONSE, answers: answers(128) }),
      json({ ...FIRST_CALL_RESPONSE, answers: answers(2) }),
    );

    const outcomes = await evaluateLiquidDecisions(questions, options(fetch, { concurrency: 1 }));

    expect(sent.map((request) => Object.keys(request.body.questions as object).length)).toEqual([
      128, 2,
    ]);
    expect(outcomes.every((outcome) => outcome.ok)).toBe(true);
  });

  it("fails only the refused question of a request", async () => {
    const { fetch } = scripted(
      json({
        ...COMBINED_RESPONSE,
        answers: { ...COMBINED_RESPONSE.answers, q1: { type: "refusal" } },
      }),
    );

    const outcomes = await evaluateLiquidDecisions([IS_BUG, TEAM, URGENCY], options(fetch));

    expect(outcomes.map((outcome) => outcome.ok)).toEqual([true, false, true]);
    expect(outcomes[1]).toMatchObject({ ok: false, error: { reason: "refused" } });
  });

  it("fails an unsupported question alone and still asks the others", async () => {
    const { fetch, sent } = scripted(json(FIRST_CALL_RESPONSE));
    const questions: DecisionQuestion[] = [IS_COMPLAINT, { ...URGENCY, integer: false }];

    const outcomes = await evaluateLiquidDecisions(questions, options(fetch));

    expect(sent).toHaveLength(1);
    expect(outcomes[0]?.ok).toBe(true);
    expect(outcomes[1]).toMatchObject({ ok: false });
    expect((outcomes[1] as { error: unknown }).error).toBeInstanceOf(
      LiquidUnsupportedQuestionError,
    );
  });

  it("fails every question of a request that failed", async () => {
    const { fetch } = scripted(json({ detail: "server error" }, 503));

    const outcomes = await evaluateLiquidDecisions([IS_BUG, TEAM], options(fetch));

    expect(outcomes.map((outcome) => (outcome.ok ? "ok" : outcome.error.code))).toEqual([
      "liquid_decision_http_error",
      "liquid_decision_http_error",
    ]);
  });

  it("refuses an invalid concurrency before any request", async () => {
    const { fetch, sent } = scripted(json(FIRST_CALL_RESPONSE));

    const error = await rejection(
      evaluateLiquidDecisions([IS_COMPLAINT], options(fetch, { concurrency: 0 })),
    );

    expect(error).toBeInstanceOf(DecisionRequestError);
    expect(sent).toHaveLength(0);
  });
});

/**
 * `estimateLiquidNumber` asks `{ type: "number", instructions, range }`, which d1.2 answers with a
 * median and the 10th to 90th percentile. The response below was recorded from `d1.2` on
 * 2026-12-07 for the range 0 to 10 with no `step`, every value kept.
 */
const URGENCY_NUMBER: LiquidNumberQuestion = {
  question: "How urgent is this, from 0 to 10?",
  context: TICKET,
  min: 0,
  max: 10,
};
const NUMBER_RESPONSE = {
  model: "d1.2",
  answers: {
    q0: {
      type: "number",
      number: 9.21259842519685,
      interval: [8.11023622047244, 9.763779527559056],
      unit: null,
    },
  },
  usage: { input_tokens: 97, output_tokens: 0, cost: 1.94e-6 },
};

describe("estimateLiquidNumber", () => {
  it("asks a number estimate over the range, with the context as state", async () => {
    const { fetch, sent } = scripted(json(NUMBER_RESPONSE));

    await estimateLiquidNumber(URGENCY_NUMBER, options(fetch));

    expect(sent[0]?.body.state).toEqual(TICKET);
    expect((sent[0]?.body.questions as Record<string, unknown>).q0).toEqual({
      type: "number",
      instructions: URGENCY_NUMBER.question,
      range: [0, 10],
    });
  });

  it("answers the median and the interval", async () => {
    const { fetch } = scripted(json(NUMBER_RESPONSE));

    const estimate = await estimateLiquidNumber(URGENCY_NUMBER, options(fetch));

    expect(estimate).toEqual({
      value: 9.21259842519685,
      interval: [8.11023622047244, 9.763779527559056],
      reason: expect.stringContaining("9.21259842519685"),
      model: "d1.2",
      usage: { inputTokens: 97, outputTokens: 0 },
    });
  });

  it("refuses a median outside the range as a malformed answer", async () => {
    const answers = { q0: { ...NUMBER_RESPONSE.answers.q0, number: 10.5 } };
    const { fetch } = scripted(json({ ...NUMBER_RESPONSE, answers }));

    const error = await rejection(estimateLiquidNumber(URGENCY_NUMBER, options(fetch)));

    expect(error).toBeInstanceOf(LiquidDecisionError);
    expect((error as LiquidDecisionError).message).toContain("from 0 to 10");
  });

  it("refuses an interval that is not two ordered numbers", async () => {
    const answers = { q0: { ...NUMBER_RESPONSE.answers.q0, interval: [9.7, 8.1] } };
    const { fetch } = scripted(json({ ...NUMBER_RESPONSE, answers }));

    const error = await rejection(estimateLiquidNumber(URGENCY_NUMBER, options(fetch)));

    expect(error).toBeInstanceOf(LiquidDecisionError);
    expect((error as LiquidDecisionError).message).toContain("interval");
  });

  it("refuses a range whose min is not below max before any request", async () => {
    const { fetch, sent } = scripted(json(NUMBER_RESPONSE));

    const error = await rejection(
      estimateLiquidNumber({ ...URGENCY_NUMBER, min: 10, max: 10 }, options(fetch)),
    );

    expect(error).toBeInstanceOf(DecisionRequestError);
    expect(sent).toHaveLength(0);
  });

  it("asks a range that holds no whole number, which a decision score refuses", async () => {
    const { fetch, sent } = scripted(
      json({
        ...NUMBER_RESPONSE,
        answers: { q0: { type: "number", number: 0.3, interval: [0.25, 0.4], unit: null } },
      }),
    );

    const estimate = await estimateLiquidNumber(
      { question: "What share of this ticket is a complaint?", min: 0.1, max: 0.9 },
      options(fetch),
    );

    expect((sent[0]?.body.questions as Record<string, { range: unknown }>).q0?.range).toEqual([
      0.1, 0.9,
    ]);
    expect(estimate.value).toBe(0.3);
  });
});
