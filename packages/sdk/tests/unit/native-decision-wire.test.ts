/**
 * `evaluateNativeDecisions` against each provider's documented System One exchange.
 *
 * No Celeris, Fastino, Levanto, Nace or SubQ key exists on the machine that wrote this, so nothing
 * here reached a provider: a fake `fetch` checks the request the SDK builds and answers with the
 * response the provider documents. Every fixture is a documented example, read 2026-12-03, with
 * the question names replaced by the SDK's `q0`, `q1`, ... and every answer value kept:
 *
 * - Celeris, https://docs.celeris.ai/decisions.md, "Question types" (refund / team / frustration).
 * - Fastino, https://docs.fastino.ai/inference/systemone.md, "Combining multiple questions"
 *   (department / urgency) and "Complete request" (refund_allowed).
 * - Levanto, https://docs.levanto.ai/systemone.md, "Request" and "Response" (billing / tone /
 *   urgency).
 * - Nace, https://console.nace.ai/docs/drex/api-reference/systemone.md, the `support_ticket`
 *   example of the OpenAPI document (category / sentiment / wants_refund).
 * - SubQ, https://docs.subq.ai/markdown/endpoints/decisions-api.md, "Example" and "Response"
 *   (escalate / queue / acuity).
 *
 * Where a documented question carries something a `DecisionQuestion` cannot say (score level
 * descriptions, a `null` option description, noul criteria), the fixture keeps the question text
 * and the comment beside it names the difference.
 */

import { describe, expect, it } from "vitest";

import { evaluateNativeDecisions } from "../../src/native-decision.js";
import type {
  BooleanDecisionQuestion,
  ChoiceDecisionQuestion,
  ScoreDecisionQuestion,
} from "../../src/types/decision.js";
import type { NativeDecisionResult } from "../../src/types/native-decision.js";
import { jsonResponse, scriptedFetch } from "../helpers/scripted-fetch.js";

const KEY = "native_example_not_real";
// A 1x1 PNG, from OpenClaw `extensions/levanto/registration.test.ts`.
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aOZkAAAAASUVORK5CYII=";

function results(
  outcomes: Awaited<ReturnType<typeof evaluateNativeDecisions>>,
): NativeDecisionResult[] {
  return outcomes.map((outcome) => {
    if (!outcome.ok) throw outcome.error;
    return outcome.result;
  });
}

describe("Celeris", () => {
  const ticket = {
    subject: "Charged twice",
    body: "I was charged twice this month and nobody has answered my emails for a week. Please refund one of the payments.",
  };
  const refund: BooleanDecisionQuestion = {
    kind: "boolean",
    question: "The customer is asking for a refund.",
    context: ticket,
  };
  const team: ChoiceDecisionQuestion = {
    kind: "choice",
    question: "Which team should handle this ticket?",
    context: ticket,
    options: {
      billing: "Payments, invoices and refunds.",
      technical: "Bugs and outages.",
      sales: "Upgrades and quotes.",
    },
  };
  // Celeris's example describes the levels ("Calm.", "Annoyed.", "Angry."); a score question
  // sends its whole numbers instead.
  const frustration: ScoreDecisionQuestion = {
    kind: "score",
    question: "How frustrated is the customer?",
    context: ticket,
    min: 0,
    max: 2,
    integer: true,
  };
  const response = {
    model: "celeris-1.1-decision",
    answers: {
      q0: { type: "noul", noul: 0.98 },
      q1: {
        type: "choice",
        choice: "billing",
        probabilities: { billing: 0.97, technical: 0.02, sales: 0.01 },
        confidence: 0.96,
      },
      q2: {
        type: "score",
        score: 1.37,
        probabilities: { "0": 0.03, "1": 0.57, "2": 0.4 },
        confidence: 0.36,
        legend: { "0": "Calm.", "1": "Annoyed.", "2": "Angry." },
      },
    },
    usage: { input_tokens: 231, output_tokens: 0 },
  };

  it("posts the documented request to Celeris's System One endpoint with a bearer key", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(response));

    await evaluateNativeDecisions([refund, team, frustration], {
      provider: "celeris",
      apiKey: KEY,
      fetch,
    });

    expect(sent[0]?.url).toBe("https://inference.celeris.ai/celeris-1-decision/v1/systemone");
    expect(sent[0]?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(sent[0]?.body).toEqual({
      model: "celeris-1.1-decision",
      state: ticket,
      questions: {
        q0: { type: "noul", instructions: "The customer is asking for a refund." },
        q1: {
          type: "choice",
          instructions: "Which team should handle this ticket?",
          criteria: team.options,
        },
        q2: {
          type: "score",
          instructions: "How frustrated is the customer?",
          criteria: ["0", "1", "2"],
        },
      },
    });
  });

  it("reads Celeris's documented answers into values and estimates", async () => {
    const { fetch } = scriptedFetch(jsonResponse(response));

    const outcomes = await evaluateNativeDecisions([refund, team, frustration], {
      provider: "celeris",
      apiKey: KEY,
      fetch,
    });

    expect(results(outcomes).map((result) => result.value)).toEqual([true, "billing", 1]);
    expect(results(outcomes)[2]?.estimate).toEqual({
      kind: "score",
      position: 1.37,
      probabilities: [0.03, 0.57, 0.4],
      confidence: 0.36,
    });
  });

  it("names Celeris images image_1, image_2 under x_celeris, as its docs refer to them", async () => {
    const { fetch, sent } = scriptedFetch(
      jsonResponse({ ...response, answers: { q0: response.answers.q0 } }),
    );

    await evaluateNativeDecisions([refund], {
      provider: "celeris",
      apiKey: KEY,
      fetch,
      images: [PNG, PNG],
    });

    expect(sent[0]?.body.x_celeris).toEqual({ images: { image_1: PNG, image_2: PNG } });
  });
});

describe("Fastino", () => {
  const request =
    "Refund request: the receipt is attached, the purchase was 10 days ago, and refunds are allowed within 30 days.";
  const department: ChoiceDecisionQuestion = {
    kind: "choice",
    question: "Which team should handle this request?",
    context: request,
    options: {
      billing: "Payment or charge disputes",
      returns: "Refund or return requests",
      shipping: "Delivery or shipping issues",
    },
  };
  // Fastino's example describes the three levels; a score question sends 0, 1 and 2.
  const urgency: ScoreDecisionQuestion = {
    kind: "score",
    question: "How urgent is this request?",
    context: request,
    min: 0,
    max: 2,
    integer: true,
  };
  const response = {
    model: "glide",
    answers: {
      q0: {
        type: "choice",
        choice: "returns",
        confidence: 0.9992611288391886,
        probabilities: {
          billing: 0.00031500429476013744,
          returns: 0.9995761331339488,
          shipping: 0.00010886257129113499,
        },
      },
      q1: {
        type: "score",
        score: 0,
        expected_level: 0.27621539375795195,
        confidence: 0.4999999998141525,
        probabilities: {
          "0": 0.7412615353520668,
          "1": 0.24126153553791435,
          "2": 0.017476929110018805,
        },
        legend: {
          "0": "low urgency, can wait",
          "1": "medium urgency, handle soon",
          "2": "high urgency, handle immediately",
        },
      },
    },
    usage: { input_tokens: 743, output_tokens: 252 },
    token_usage: 995,
  };

  it("sends the key as X-API-Key and keeps the request out of Fastino's storage", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(response));

    await evaluateNativeDecisions([department, urgency], {
      provider: "fastino",
      apiKey: KEY,
      fetch,
    });

    expect(sent[0]?.url).toBe("https://api.fastino.ai/v1/systemone");
    expect(sent[0]?.headers.get("x-api-key")).toBe(KEY);
    expect(sent[0]?.headers.get("authorization")).toBeNull();
    expect(sent[0]?.body).toMatchObject({ model: "fastino/GLiDE", state: request, store: false });
  });

  it("places a Fastino score at expected_level, not at its most probable level", async () => {
    const { fetch } = scriptedFetch(jsonResponse(response));

    const [, score] = results(
      await evaluateNativeDecisions([department, urgency], {
        provider: "fastino",
        apiKey: KEY,
        fetch,
      }),
    );

    expect(score?.estimate).toMatchObject({ kind: "score", position: 0.27621539375795195 });
    expect(score?.value).toBe(0);
  });

  it("reports the model and usage Fastino returned", async () => {
    const { fetch } = scriptedFetch(jsonResponse(response));

    const [choice] = results(
      await evaluateNativeDecisions([department, urgency], {
        provider: "fastino",
        apiKey: KEY,
        fetch,
      }),
    );

    expect(choice).toMatchObject({
      provider: "fastino",
      value: "returns",
      model: "glide",
      usage: { inputTokens: 743, outputTokens: 252 },
    });
  });

  it("reads the confidence Fastino puts on a noul answer", async () => {
    const { fetch } = scriptedFetch(
      jsonResponse({
        model: "glide",
        answers: { q0: { type: "noul", noul: 0.99767683794902, confidence: 0.9953536758980399 } },
        usage: { input_tokens: 89, output_tokens: 1 },
        token_usage: 90,
      }),
    );
    const qualifies: BooleanDecisionQuestion = {
      kind: "boolean",
      question: "Does this request qualify for a refund?",
      context: request,
    };

    const [result] = results(
      await evaluateNativeDecisions([qualifies], { provider: "fastino", apiKey: KEY, fetch }),
    );

    expect(result?.estimate).toEqual({
      kind: "boolean",
      probabilityTrue: 0.99767683794902,
      confidence: 0.9953536758980399,
    });
  });

  it("puts Fastino images in an array state after the text, as image_url parts", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(response));

    await evaluateNativeDecisions([department, urgency], {
      provider: "fastino",
      apiKey: KEY,
      fetch,
      images: [PNG],
    });

    expect(sent[0]?.body.state).toEqual([
      { type: "text", text: request },
      { type: "image_url", image_url: { url: PNG } },
    ]);
  });
});

describe("Levanto", () => {
  const message = { subject: "Duplicate charge", message: "I was charged twice. Please help." };
  const billing: BooleanDecisionQuestion = {
    kind: "boolean",
    question: "Is this message about billing?",
    context: message,
  };
  // Levanto's example sends the tone question with criteria only; a choice question has text.
  const tone: ChoiceDecisionQuestion = {
    kind: "choice",
    question: "What is the tone of this message?",
    context: message,
    options: { angry: "Upset or hostile", calm: "Neutral or polite" },
  };
  const urgency: ScoreDecisionQuestion = {
    kind: "score",
    question: "How urgent is this message?",
    context: message,
    min: 0,
    max: 2,
    integer: true,
  };
  const response = {
    model: "levanto-sage-2",
    answers: {
      q0: { type: "noul", noul: 0.9987, confidence: 0.9987 },
      q1: {
        type: "choice",
        choice: "calm",
        confidence: 0.82,
        probabilities: { angry: 0.18, calm: 0.82 },
      },
      q2: {
        type: "score",
        score: 1.62,
        confidence: 0.66,
        legend: { "0": "Can wait", "1": "This week", "2": "Today" },
        probabilities: { "0": 0.05, "1": 0.29, "2": 0.66 },
      },
    },
    usage: { input_tokens: 202, output_tokens: 0 },
  };

  it("posts to Levanto's System One endpoint with Sage's reasoning option", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(response));

    await evaluateNativeDecisions([billing, tone, urgency], {
      provider: "levanto",
      apiKey: KEY,
      fetch,
      reasoning: "auto",
    });

    expect(sent[0]?.url).toBe("https://api.levanto.ai/v1/systemone");
    expect(sent[0]?.body).toMatchObject({
      model: "levanto-sage-2",
      state: message,
      reasoning: "auto",
    });
  });

  it("reads Levanto's documented answers into values", async () => {
    const { fetch } = scriptedFetch(jsonResponse(response));

    const outcomes = await evaluateNativeDecisions([billing, tone, urgency], {
      provider: "levanto",
      apiKey: KEY,
      fetch,
    });

    expect(results(outcomes).map((result) => result.value)).toEqual([true, "calm", 2]);
  });

  it("splits a context with more than 64 questions across requests, Levanto's per-request limit", async () => {
    const answers = (count: number) =>
      Object.fromEntries(Array.from({ length: count }, (_, i) => [`q${i}`, response.answers.q0]));
    const { fetch, sent } = scriptedFetch(
      jsonResponse({ ...response, answers: answers(64) }),
      jsonResponse({ ...response, answers: answers(1) }),
    );

    await evaluateNativeDecisions(
      Array.from({ length: 65 }, () => billing),
      { provider: "levanto", apiKey: KEY, fetch, concurrency: 1 },
    );

    expect(sent.map((request) => Object.keys(request.body.questions as object).length)).toEqual([
      64, 1,
    ]);
  });
});

describe("Nace", () => {
  const ticket = "I was charged twice for my March invoice. Please refund one of the charges.";
  // Nace's example gives `other` a null description; a choice question's descriptions are text.
  const category: ChoiceDecisionQuestion = {
    kind: "choice",
    question: "What is this support ticket about?",
    context: ticket,
    options: {
      billing: "Payments, invoices, refunds, or charges",
      technical: "Bugs, errors, or outages",
      account: "Login, profile, or permissions",
      other: "Anything else",
    },
  };
  const sentiment: ScoreDecisionQuestion = {
    kind: "score",
    question: "How upset is the customer?",
    context: ticket,
    min: 0,
    max: 3,
    integer: true,
  };
  const wantsRefund: BooleanDecisionQuestion = {
    kind: "boolean",
    question: "Is the customer asking for a refund?",
    context: ticket,
  };
  // Nace returns `legend` as an array unless asked otherwise; the SDK reads no legend.
  const response = {
    model: "drex-max-v1.2",
    answers: {
      q0: {
        type: "choice",
        choice: "billing",
        confidence: 0.986,
        probabilities: { billing: 0.9895, technical: 0.005, account: 0.0006, other: 0.0049 },
      },
      q1: {
        type: "score",
        score: 1.5306,
        legend: ["Calm", "Mildly annoyed", "Frustrated", "Angry"],
        probabilities: { "0": 0.1572, "1": 0.3516, "2": 0.2946, "3": 0.1966 },
        confidence: 0.7183,
      },
      q2: { type: "noul", noul: 0.9868, confidence: 0.9868 },
    },
    usage: { input_tokens: 106, output_tokens: 212 },
    evaluation_time_ms: 142.6,
    request_id: "req_0123456789abcdef0123456789abcdef",
  };

  it("posts to Nace's System One endpoint with the pinned Drex model", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(response));

    await evaluateNativeDecisions([category, sentiment, wantsRefund], {
      provider: "nace",
      apiKey: KEY,
      fetch,
    });

    expect(sent[0]?.url).toBe("https://console.nace.ai/v1/systemone");
    expect(sent[0]?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(sent[0]?.body).toMatchObject({ model: "drex-max-v1.2", state: ticket });
  });

  it("reads Nace's documented answers, whatever shape its legend takes", async () => {
    const { fetch } = scriptedFetch(jsonResponse(response));

    const outcomes = await evaluateNativeDecisions([category, sentiment, wantsRefund], {
      provider: "nace",
      apiKey: KEY,
      fetch,
    });

    expect(results(outcomes).map((result) => result.value)).toEqual(["billing", 2, true]);
  });

  it("sends Nace images as the top-level data URL array its schema documents", async () => {
    const { fetch, sent } = scriptedFetch(
      jsonResponse({ ...response, answers: { q0: response.answers.q2 } }),
    );

    await evaluateNativeDecisions([wantsRefund], {
      provider: "nace",
      apiKey: KEY,
      fetch,
      images: [PNG],
    });

    expect(sent[0]?.body.images).toEqual([PNG]);
  });
});

describe("SubQ", () => {
  const chat =
    "Patient with asthma reports a sore throat, fever since yesterday, and shortness of breath walking to the kitchen this morning.";
  // SubQ's example also sends noul criteria, which a boolean question has no field for.
  const escalate: BooleanDecisionQuestion = {
    kind: "boolean",
    question: "Should a nurse see this chat before the patient books anything?",
    context: chat,
  };
  // SubQ's example gives `front_desk` a null description; a choice question's descriptions are text.
  const queue: ChoiceDecisionQuestion = {
    kind: "choice",
    question: "Which team should own this chat?",
    context: chat,
    options: {
      nurse_line: "Needs a nurse to assess symptoms today",
      primary_care: "Book with the patient's own doctor",
      pharmacy: "Refill or medication question only",
      front_desk: "Anything the front desk handles",
    },
  };
  const acuity: ScoreDecisionQuestion = {
    kind: "score",
    question: "How soon should someone respond?",
    context: chat,
    min: 0,
    max: 2,
    integer: true,
  };
  const response = {
    model: "subq-snap-1.3",
    answers: {
      q0: { type: "noul", noul: 0.92 },
      q1: {
        type: "choice",
        choice: "nurse_line",
        probabilities: { nurse_line: 1, primary_care: 0, pharmacy: 0, front_desk: 0 },
        confidence: 1,
      },
      q2: {
        type: "score",
        score: 1.86,
        // SubQ echoes the levels sent; the docs send descriptions, the SDK sends the whole numbers.
        legend: { "0": "0", "1": "1", "2": "2" },
        probabilities: { "0": 0, "1": 0.13, "2": 0.87 },
        confidence: 0.79,
      },
    },
    usage: { input_tokens: 477, output_tokens: 0 },
  };

  it("posts to SubQ's Decisions API with the Snap model", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(response));

    await evaluateNativeDecisions([escalate, queue, acuity], {
      provider: "subq",
      apiKey: KEY,
      fetch,
    });

    expect(sent[0]?.url).toBe("https://api.subq.ai/v1/systemone");
    expect(sent[0]?.body).toMatchObject({ model: "subq-snap-1.3", state: chat });
  });

  it("reads SubQ's documented answers, with no confidence on a noul", async () => {
    const { fetch } = scriptedFetch(jsonResponse(response));

    const outcomes = results(
      await evaluateNativeDecisions([escalate, queue, acuity], {
        provider: "subq",
        apiKey: KEY,
        fetch,
      }),
    );

    expect(outcomes.map((result) => result.value)).toEqual([true, "nurse_line", 2]);
    expect(outcomes[0]?.estimate).toEqual({ kind: "boolean", probabilityTrue: 0.92 });
  });

  it("sends SubQ images as mediaType and base64 with no data: prefix", async () => {
    const { fetch, sent } = scriptedFetch(
      jsonResponse({ ...response, answers: { q0: response.answers.q0 } }),
    );

    await evaluateNativeDecisions([escalate], {
      provider: "subq",
      apiKey: KEY,
      fetch,
      images: [PNG],
    });

    expect(sent[0]?.body.images).toEqual([
      { mediaType: "image/png", base64: PNG.slice(PNG.indexOf(",") + 1) },
    ]);
  });
});
