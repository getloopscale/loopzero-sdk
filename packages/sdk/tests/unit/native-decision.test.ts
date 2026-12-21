/**
 * `evaluateNativeDecision` and `evaluateNativeDecisions`: option checks, provider limits, typed
 * failures and key redaction. No provider key exists on the machine that wrote this, so a fake
 * `fetch` stands in for each provider. Sources, read 2026-12-03:
 *
 * - SubQ, https://docs.subq.ai/markdown/endpoints/decisions-api.md: the documented response the
 *   malformed variants start from, the `detail` error body, the 2 to 10 levels of a score, and
 *   `529` for an overloaded service.
 * - Fastino, https://docs.fastino.ai/inference/systemone.md: 255 options and `425 model_warming`.
 * - Nace, https://console.nace.ai/docs/drex/api-reference/systemone.md: the 4194304-byte body.
 * - OpenClaw `extensions/subq/src/runtime.test.ts`: the malformed responses that must be refused
 *   ("missing answer", "missing model", "wrong type", "invalid probability", "wrong labels",
 *   "invalid score") and `src/decisions/systemone-codec.ts` for the `refusal` answer.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { DecisionRequestError } from "../../src/decision-evaluation.js";
import { AuthenticationError } from "../../src/errors.js";
import { evaluateNativeDecision, evaluateNativeDecisions } from "../../src/native-decision.js";
import {
  NativeDecisionError,
  NativeUnsupportedQuestionError,
} from "../../src/native-decision-errors.js";
import type {
  BooleanDecisionQuestion,
  ChoiceDecisionQuestion,
  ScoreDecisionQuestion,
} from "../../src/types/decision.js";
import type { NativeDecisionOptions } from "../../src/types/native-decision.js";
import { dataUrl, pngHeader } from "../helpers/image-headers.js";
import { jsonResponse, rejectionOf, scriptedFetch } from "../helpers/scripted-fetch.js";

const KEY = "native_example_not_real";
const CHAT =
  "Patient with asthma reports a sore throat, fever since yesterday, and shortness of breath walking to the kitchen this morning.";
const ESCALATE: BooleanDecisionQuestion = {
  kind: "boolean",
  question: "Should a nurse see this chat before the patient books anything?",
  context: CHAT,
};
const QUEUE: ChoiceDecisionQuestion = {
  kind: "choice",
  question: "Which team should own this chat?",
  context: CHAT,
  options: ["nurse_line", "primary_care", "pharmacy", "front_desk"],
};
const ACUITY: ScoreDecisionQuestion = {
  kind: "score",
  question: "How soon should someone respond?",
  context: CHAT,
  min: 0,
  max: 2,
  integer: true,
};

/** SubQ's documented response, with its question names replaced by q0, q1, q2. */
function subqResponse() {
  return {
    model: "subq-snap-1.3",
    answers: {
      q0: { type: "noul", noul: 0.92 } as Record<string, unknown>,
      q1: {
        type: "choice",
        choice: "nurse_line",
        probabilities: { nurse_line: 1, primary_care: 0, pharmacy: 0, front_desk: 0 } as Record<
          string,
          number
        >,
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
    } as Record<string, Record<string, unknown>>,
    usage: { input_tokens: 477, output_tokens: 0 },
  };
}

function subq(
  fetch: typeof globalThis.fetch,
  extra: Partial<NativeDecisionOptions> = {},
): NativeDecisionOptions {
  return { provider: "subq", apiKey: KEY, fetch, ...extra };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("options", () => {
  it("refuses a provider it does not know before any request", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(subqResponse()));

    const error = await rejectionOf(
      evaluateNativeDecision(ESCALATE, { ...subq(fetch), provider: "acme" as never }),
    );

    expect(error).toBeInstanceOf(DecisionRequestError);
    expect((error as Error).message).toContain(
      "provider must be one of celeris, fastino, levanto, nace, subq, typesafe",
    );
    expect(sent).toHaveLength(0);
  });

  it.each([
    null,
    undefined,
    "subq",
  ])("rejects options that are not an object (%s) as a request error", async (options) => {
    const error = await rejectionOf(evaluateNativeDecision(ESCALATE, options as never));

    expect(error).toBeInstanceOf(DecisionRequestError);
  });

  it.each<[string, Partial<NativeDecisionOptions>]>([
    ["store outside fastino", { store: true }],
    ["reasoning outside levanto", { reasoning: "on" }],
    ["images that are not data URLs", { images: ["https://example.com/receipt.png"] }],
  ])("refuses %s before any request", async (_case, extra) => {
    const { fetch, sent } = scriptedFetch(jsonResponse(subqResponse()));

    const error = await rejectionOf(evaluateNativeDecision(ESCALATE, subq(fetch, extra)));

    expect(error).toBeInstanceOf(DecisionRequestError);
    expect(sent).toHaveLength(0);
  });

  it("refuses more than one image for Levanto, whose /decide takes one", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(subqResponse()));
    const image = dataUrl("image/png", pngHeader(64, 64));

    const error = await rejectionOf(
      evaluateNativeDecision(ESCALATE, {
        provider: "levanto",
        apiKey: KEY,
        fetch,
        images: [image, image],
      }),
    );

    expect(error).toBeInstanceOf(DecisionRequestError);
    expect((error as Error).message).toContain("exactly one image");
    expect(sent).toHaveLength(0);
  });

  it("reads the key from the provider's own variable when none is passed", async () => {
    vi.stubEnv("SUBQ_API_KEY", KEY);
    const { fetch, sent } = scriptedFetch(
      jsonResponse({ ...subqResponse(), answers: { q0: subqResponse().answers.q0 } }),
    );

    await evaluateNativeDecision(ESCALATE, { provider: "subq", fetch });

    expect(sent[0]?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
  });

  it("rejects with a typed authentication error when no key is set", async () => {
    vi.stubEnv("CELERIS_API_KEY", "");
    const { fetch } = scriptedFetch(jsonResponse(subqResponse()));

    const error = await rejectionOf(
      evaluateNativeDecision(ESCALATE, { provider: "celeris", fetch }),
    );

    expect(error).toBeInstanceOf(AuthenticationError);
    expect(error).toMatchObject({ code: "native_decision_missing_api_key" });
  });

  it("refuses an invalid concurrency before any request", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(subqResponse()));

    const error = await rejectionOf(
      evaluateNativeDecisions([ESCALATE], { ...subq(fetch), concurrency: 33 }),
    );

    expect(error).toBeInstanceOf(DecisionRequestError);
    expect(sent).toHaveLength(0);
  });
});

describe("provider limits", () => {
  it("refuses a score with more levels than SubQ's 10 before any request", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(subqResponse()));

    const error = await rejectionOf(evaluateNativeDecision({ ...ACUITY, max: 10 }, subq(fetch)));

    expect(error).toBeInstanceOf(NativeUnsupportedQuestionError);
    expect(error).toMatchObject({ provider: "subq", reason: "too_many_levels" });
    expect(sent).toHaveLength(0);
  });

  it("refuses a choice with more options than Fastino's 255 before any request", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(subqResponse()));
    const options = Array.from({ length: 256 }, (_, i) => `option_${i}`);

    const error = await rejectionOf(
      evaluateNativeDecision({ ...QUEUE, options }, { provider: "fastino", apiKey: KEY, fetch }),
    );

    expect(error).toMatchObject({ provider: "fastino", reason: "too_many_options" });
    expect(sent).toHaveLength(0);
  });

  it("refuses a choice with more options than SubQ's 2500 before any request", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(subqResponse()));
    const options = Array.from({ length: 2501 }, (_, i) => `option_${i}`);

    const error = await rejectionOf(evaluateNativeDecision({ ...QUEUE, options }, subq(fetch)));

    expect(error).toMatchObject({ provider: "subq", reason: "too_many_options" });
    expect((error as Error).message).toContain("2500");
    expect(sent).toHaveLength(0);
  });

  it("holds SubQ's retired model ids to their earlier 255 options", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(subqResponse()));
    const options = Array.from({ length: 256 }, (_, i) => `option_${i}`);

    const error = await rejectionOf(
      evaluateNativeDecision({ ...QUEUE, options }, subq(fetch, { model: "subq-snap-preview" })),
    );

    expect(error).toMatchObject({ provider: "subq", reason: "too_many_options" });
    expect((error as Error).message).toContain("255");
    expect(sent).toHaveLength(0);
  });

  it("holds SubQ's retired model ids to their earlier 4 images", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(subqResponse()));
    const images = Array.from({ length: 5 }, () => "data:image/png;base64,iVBORw0KGgo=");

    const error = await rejectionOf(
      evaluateNativeDecision(ESCALATE, subq(fetch, { model: "subq-snap-1.1", images })),
    );

    expect(error).toBeInstanceOf(DecisionRequestError);
    expect((error as Error).message).toContain("4");
    expect(sent).toHaveLength(0);
  });

  it("splits a batch for a retired SubQ model at 128 questions a request", async () => {
    const answers = Object.fromEntries(
      Array.from({ length: 128 }, (_, i) => [`q${i}`, { type: "noul", noul: 0.5, confidence: 1 }]),
    );
    const body = { model: "subq-snap-1.1", answers, usage: { input_tokens: 1, output_tokens: 0 } };
    const one = {
      model: "subq-snap-1.1",
      answers: { q0: { type: "noul", noul: 0.5, confidence: 1 } },
      usage: { input_tokens: 1, output_tokens: 0 },
    };
    const { fetch, sent } = scriptedFetch(jsonResponse(body), jsonResponse(one));
    const questions = Array.from({ length: 129 }, () => ESCALATE);

    await evaluateNativeDecisions(questions, subq(fetch, { model: "subq-snap-1.1" }));

    expect(sent).toHaveLength(2);
  });

  it("refuses a score without integer: true, since these models score discrete levels", async () => {
    const { fetch } = scriptedFetch(jsonResponse(subqResponse()));

    const error = await rejectionOf(
      evaluateNativeDecision({ ...ACUITY, integer: false }, subq(fetch)),
    );

    expect(error).toMatchObject({ reason: "score_not_integer" });
  });

  it("refuses a body over Nace's 4194304 bytes before any request", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(subqResponse()));
    const huge = { ...ESCALATE, context: "x".repeat(4 * 1024 * 1024) };

    const error = await rejectionOf(
      evaluateNativeDecision(huge, { provider: "nace", apiKey: KEY, fetch }),
    );

    expect(error).toBeInstanceOf(DecisionRequestError);
    expect((error as Error).message).toContain("Nace accepts at most 4194304");
    expect(sent).toHaveLength(0);
  });
});

describe("failures", () => {
  it("keeps a provider error body with the key masked", async () => {
    const detail = { error_type: "authentication_error", message: `invalid key ${KEY}` };
    const { fetch } = scriptedFetch(jsonResponse({ detail }, 401));

    const error = (await rejectionOf(
      evaluateNativeDecision(ESCALATE, subq(fetch)),
    )) as NativeDecisionError;

    expect(error).toMatchObject({
      provider: "subq",
      reason: "http_status",
      statusCode: 401,
      isRetryable: false,
    });
    expect(error.body).toContain("authentication_error");
    expect(error.body).not.toContain(KEY);
    expect(error.message).not.toContain(KEY);
  });

  it.each([
    ["fastino", 425],
    ["subq", 529],
  ] as const)("marks %s's %i as retryable", async (provider, status) => {
    const { fetch } = scriptedFetch(jsonResponse({ detail: "not now" }, status));

    const error = await rejectionOf(
      evaluateNativeDecision(ESCALATE, { provider, apiKey: KEY, fetch }),
    );

    expect(error).toMatchObject({
      code: "native_decision_http_error",
      statusCode: status,
      isRetryable: true,
    });
  });

  it("discards a 2xx body that repeats the key", async () => {
    const { fetch } = scriptedFetch(jsonResponse({ ...subqResponse(), model: KEY }));

    const error = (await rejectionOf(
      evaluateNativeDecision(ESCALATE, subq(fetch)),
    )) as NativeDecisionError;

    expect(error.reason).toBe("invalid_response");
    expect(error.body).toBeUndefined();
  });

  it.each<[string, (payload: ReturnType<typeof subqResponse>) => void]>([
    ["missing answer", (p) => Reflect.deleteProperty(p.answers, "q1")],
    ["missing model", (p) => Object.assign(p, { model: "" })],
    ["wrong type", (p) => Object.assign(p.answers.q0 as object, { type: "boolean" })],
    ["invalid probability", (p) => Object.assign(p.answers.q0 as object, { noul: 1.1 })],
    [
      "wrong labels",
      (p) => Reflect.deleteProperty(p.answers.q1?.probabilities as object, "pharmacy"),
    ],
    ["invalid score", (p) => Object.assign(p.answers.q2 as object, { score: 3 })],
  ])("refuses a response with a %s and returns no partial answers", async (_case, mutate) => {
    const payload = subqResponse();
    mutate(payload);
    const { fetch } = scriptedFetch(jsonResponse(payload));

    const outcomes = await evaluateNativeDecisions([ESCALATE, QUEUE, ACUITY], subq(fetch));

    expect(outcomes.map((outcome) => (outcome.ok ? "ok" : outcome.error.code))).toEqual([
      "native_decision_invalid_response",
      "native_decision_invalid_response",
      "native_decision_invalid_response",
    ]);
  });

  it("refuses a Fastino score that carries no expected_level", async () => {
    const answer = {
      type: "score",
      score: 1,
      confidence: 0.5,
      probabilities: { "0": 0.2, "1": 0.6, "2": 0.2 },
    };
    const { fetch } = scriptedFetch(
      jsonResponse({
        model: "glide",
        answers: { q0: answer },
        usage: { input_tokens: 1, output_tokens: 0 },
      }),
    );

    const error = await rejectionOf(
      evaluateNativeDecision(ACUITY, { provider: "fastino", apiKey: KEY, fetch }),
    );

    expect(error).toMatchObject({ reason: "invalid_response" });
    expect((error as Error).message).toContain("expected_level must be from 0 to 2");
  });

  it.each([
    ["is not the levels sent", { "0": "0", "1": "2", "2": "1" }],
    ["is missing", undefined],
  ])("refuses a SubQ score whose legend %s", async (_case, legend) => {
    const { q2 } = subqResponse().answers;
    const answer = { ...q2, legend };
    const { fetch } = scriptedFetch(
      jsonResponse({
        model: "subq-snap-1.3",
        answers: { q0: answer },
        usage: { input_tokens: 1, output_tokens: 0 },
      }),
    );

    const error = await rejectionOf(evaluateNativeDecision(ACUITY, subq(fetch)));

    expect(error).toBeInstanceOf(NativeDecisionError);
    expect(error).toMatchObject({ reason: "invalid_response" });
    expect((error as Error).message).toContain("legend");
  });

  it("fails only the refused question of a request", async () => {
    const payload = subqResponse();
    payload.answers.q1 = { type: "refusal" };
    const { fetch } = scriptedFetch(jsonResponse(payload));

    const outcomes = await evaluateNativeDecisions([ESCALATE, QUEUE, ACUITY], subq(fetch));

    expect(outcomes.map((outcome) => outcome.ok)).toEqual([true, false, true]);
    expect(outcomes[1]).toMatchObject({
      ok: false,
      error: { provider: "subq", reason: "refused" },
    });
  });

  it("fails every question of a request that failed", async () => {
    const { fetch } = scriptedFetch(jsonResponse({ detail: "server error" }, 503));

    const outcomes = await evaluateNativeDecisions([ESCALATE, QUEUE], subq(fetch));

    expect(
      outcomes.every((outcome) => !outcome.ok && outcome.error instanceof NativeDecisionError),
    ).toBe(true);
  });

  it("rejects with cancelled when the caller's signal is already aborted", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(subqResponse()));

    const error = await rejectionOf(
      evaluateNativeDecision(ESCALATE, subq(fetch, { signal: AbortSignal.abort() })),
    );

    expect(error).toMatchObject({ code: "native_decision_cancelled" });
    expect(sent).toHaveLength(0);
  });
});
