/**
 * `evaluateRerankDecision` against `/rerank` exchanges recorded on 2026-12-01 from live local
 * servers serving `BAAI/bge-reranker-base`: Hugging Face TEI `cpu-1.9.4` (protocol `"tei"`) and
 * Infinity `0.0.80-cpu` (protocol `"cohere"`, the Cohere/Jina shape). The fake `fetch` replays the
 * recorded response and asserts that the request the SDK builds is the request that was recorded,
 * so a drift in either half fails here.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { DecisionRequestError } from "../../src/decision-evaluation.js";
import {
  evaluateRerankDecision,
  RerankBackendError,
  RerankUnsupportedQuestionError,
} from "../../src/rerank-decision.js";
import type { ScoreDecisionQuestion } from "../../src/types/decision.js";
import type {
  RerankDecisionOptions,
  RerankDecisionQuestion,
  RerankProtocol,
} from "../../src/types/rerank-decision.js";

const DIR = join(import.meta.dirname, "../fixtures/rerank-recordings-2026-12-01");
const BASE_URL = "http://127.0.0.1:8089";
const MODEL = "BAAI/bge-reranker-base";

interface RecordedExchange {
  recorded_on: string;
  server: string;
  protocol: RerankProtocol;
  request: { path: string; body: Record<string, unknown> };
  response: { status: number; content_type: string | null; body: unknown };
}

function recording(file: string): RecordedExchange {
  return JSON.parse(readFileSync(join(DIR, file), "utf8")) as RecordedExchange;
}

/** A `fetch` that checks the request against the recording and answers with its response. */
function replay(exchange: RecordedExchange, seen: { url?: string; headers?: Headers } = {}) {
  const fake: typeof fetch = async (input, init) => {
    seen.url = String(input);
    seen.headers = new Headers(init?.headers);
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual(exchange.request.body);
    const { status, content_type, body } = exchange.response;
    const text = typeof body === "string" ? body : JSON.stringify(body);
    return new Response(text, {
      status,
      headers: content_type !== null ? { "content-type": content_type } : {},
    });
  };
  return fake;
}

const TICKET = "Checkout returns HTTP 500 for every customer since 09:00. Nobody can pay.";
const ROUTING = {
  kind: "choice",
  question: "Which team owns this ticket?",
  context: TICKET,
  options: {
    billing: "Invoices, refunds and changes to billing details",
    support: "Outages, errors and bugs that stop customers from using the product",
    sales: "Questions about pricing plans before buying",
  },
} as const;
const MESSAGE = "How do I reset my password?";
const RELEVANT = "To reset your password, open Settings, then Security, and choose Reset password.";
const IRRELEVANT = "Our office is closed on public holidays and reopens the next working day.";

function boolean(passage: string): RerankDecisionQuestion {
  return {
    kind: "boolean",
    question: "Would this passage help answer the message?",
    context: MESSAGE,
    instructions: passage,
  };
}

function teiOptions(file: string, extra: Partial<RerankDecisionOptions> = {}) {
  return {
    protocol: "tei",
    baseUrl: `${BASE_URL}/`,
    fetch: replay(recording(file)),
    ...extra,
  } satisfies RerankDecisionOptions;
}

function cohereOptions(file: string, extra: Partial<RerankDecisionOptions> = {}) {
  return {
    protocol: "cohere",
    baseUrl: "http://127.0.0.1:8090",
    model: MODEL,
    fetch: replay(recording(file)),
    ...extra,
  } satisfies RerankDecisionOptions;
}

describe("evaluateRerankDecision over the TEI protocol", () => {
  it("routes a choice to the best-scored option and reports the raw scores", async () => {
    const seen: { url?: string; headers?: Headers } = {};
    const result = await evaluateRerankDecision(ROUTING, {
      protocol: "tei",
      baseUrl: `${BASE_URL}//`,
      fetch: replay(recording("tei-choice-ticket-routing.json"), seen),
    });

    expect(seen.url).toBe(`${BASE_URL}/rerank`);
    expect(seen.headers?.has("authorization")).toBe(false);
    const value: "billing" | "support" | "sales" = result.value;
    expect(value).toBe("support");
    expect(result.scores).toEqual({
      billing: 0.0009976631,
      support: 0.0020591668,
      sales: 0.00003735643,
    });
    expect(result).toMatchObject({ kind: "choice", model: null, protocol: "tei" });
    expect(result).not.toHaveProperty("confidence");
    expect(result.reason).toContain('"support" has the highest relevance of 3 options');
  });

  it("answers a boolean true when the relevance reaches the threshold", async () => {
    const result = await evaluateRerankDecision(
      boolean(RELEVANT),
      teiOptions("tei-boolean-relevant-passage.json", { booleanThreshold: 0.5, model: MODEL }),
    );

    expect(result.value).toBe(true);
    expect(result.scores).toEqual({ relevance: 0.9957749 });
    expect(result.booleanThreshold).toBe(0.5);
    expect(result.model).toBe(MODEL);
    expect(result.reason).toBe("relevance 0.9957749 >= threshold 0.5");
  });

  it("answers a boolean false when the relevance stays below the threshold", async () => {
    const result = await evaluateRerankDecision(
      boolean(IRRELEVANT),
      teiOptions("tei-boolean-irrelevant-passage.json", { booleanThreshold: 0.5 }),
    );

    expect(result.value).toBe(false);
    expect(result.scores).toEqual({ relevance: 0.00003743135 });
  });

  it("refuses raw logit scores as an invalid response instead of rescaling them", async () => {
    const exchange = recording("tei-raw-logit-scores.json");
    const fake: typeof fetch = async () =>
      new Response(JSON.stringify(exchange.response.body), { status: 200 });

    const err = await evaluateRerankDecision(
      { ...ROUTING, options: { relevant: RELEVANT, irrelevant: IRRELEVANT }, context: MESSAGE },
      { protocol: "tei", baseUrl: BASE_URL, fetch: fake },
    ).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(RerankBackendError);
    expect(err).toMatchObject({ reason: "invalid_response", code: "rerank_invalid_response" });
    expect((err as Error).message).toContain("score 5.4624863 of index 0 is outside 0..1");
  });

  it("surfaces the server's 422 for an oversized batch as a non-retryable http error", async () => {
    const options = Object.fromEntries(
      Array.from({ length: 33 }, (_, i) => [`o${i}`, `document ${i}`]),
    );
    const err = await evaluateRerankDecision(
      { kind: "choice", question: "q", options },
      teiOptions("tei-batch-too-large.json"),
    ).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(RerankBackendError);
    expect(err).toMatchObject({
      reason: "http_status",
      code: "rerank_http_error",
      statusCode: 422,
      isRetryable: false,
      metadata: { provider: "rerank-tei", code: "invalid_request", statusCode: 422 },
    });
    expect((err as Error).message).toContain("batch size 33 > maximum allowed batch size 32");
  });
});

describe("evaluateRerankDecision over the Cohere protocol", () => {
  it("routes the same choice from a results[] body and sends the model and bearer key", async () => {
    const seen: { url?: string; headers?: Headers } = {};
    const result = await evaluateRerankDecision(ROUTING, {
      protocol: "cohere",
      baseUrl: "http://127.0.0.1:8090",
      model: MODEL,
      apiKey: "test-key",
      fetch: replay(recording("cohere-choice-ticket-routing.json"), seen),
    });

    expect(seen.url).toBe("http://127.0.0.1:8090/rerank");
    expect(seen.headers?.get("authorization")).toBe("Bearer test-key");
    expect(result.value).toBe("support");
    expect(result.model).toBe(MODEL);
    expect(Object.keys(result.scores).sort()).toEqual(["billing", "sales", "support"]);
  });

  it("answers booleans from the results[] relevance_score", async () => {
    const yes = await evaluateRerankDecision(
      boolean(RELEVANT),
      cohereOptions("cohere-boolean-relevant-passage.json", { booleanThreshold: 0.5 }),
    );
    const no = await evaluateRerankDecision(
      boolean(IRRELEVANT),
      cohereOptions("cohere-boolean-irrelevant-passage.json", { booleanThreshold: 0.5 }),
    );

    expect([yes.value, no.value]).toEqual([true, false]);
  });

  it("reads Voyage's data[] array as the same shape", async () => {
    // Voyage answers { data: [{ index, relevance_score }] } (docs.voyageai.com/reference/reranker-api).
    const body = { object: "list", data: [{ index: 0, relevance_score: 0.71 }], model: "rerank-2" };
    const fake: typeof fetch = async () => new Response(JSON.stringify(body), { status: 200 });

    const result = await evaluateRerankDecision(boolean(RELEVANT), {
      protocol: "cohere",
      baseUrl: "https://api.voyageai.com/v1",
      model: "rerank-2",
      booleanThreshold: 0.7,
      fetch: fake,
    });

    expect(result.value).toBe(true);
  });

  it("refuses a TEI array when the caller chose the cohere protocol", async () => {
    const exchange = recording("tei-boolean-relevant-passage.json");
    const fake: typeof fetch = async () =>
      new Response(JSON.stringify(exchange.response.body), { status: 200 });

    const err = await evaluateRerankDecision(boolean(RELEVANT), {
      protocol: "cohere",
      baseUrl: BASE_URL,
      model: MODEL,
      booleanThreshold: 0.5,
      fetch: fake,
    }).catch((e: unknown) => e);

    expect(err).toMatchObject({ reason: "invalid_response" });
    expect((err as Error).message).toContain("results[] or data[]");
  });

  it("reports TEI's plain-text 422 when a cohere body reaches a TEI server", async () => {
    const exchange = recording("tei-cohere-body-sent-to-tei.json");
    const fake: typeof fetch = async () =>
      new Response(String(exchange.response.body), { status: exchange.response.status });

    const err = await evaluateRerankDecision(boolean(RELEVANT), {
      protocol: "cohere",
      baseUrl: BASE_URL,
      model: MODEL,
      booleanThreshold: 0.5,
      fetch: fake,
    }).catch((e: unknown) => e);

    expect(err).toMatchObject({ reason: "http_status", statusCode: 422 });
    expect((err as Error).message).toContain("missing field `texts`");
  });
});

describe("evaluateRerankDecision refuses what a reranker cannot answer, before any request", () => {
  const neverCalled: typeof fetch = async () => {
    throw new Error("no request may be sent");
  };

  it("refuses a score question with a typed unsupported error", async () => {
    const score: ScoreDecisionQuestion = {
      kind: "score",
      question: "How urgent?",
      min: 0,
      max: 10,
    };
    const err = await evaluateRerankDecision(score as unknown as RerankDecisionQuestion, {
      protocol: "tei",
      baseUrl: BASE_URL,
      fetch: neverCalled,
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(RerankUnsupportedQuestionError);
    expect(err).toMatchObject({ reason: "score_question", code: "rerank_unsupported_question" });
  });

  it("refuses a choice with instructions rather than dropping them", async () => {
    const err = await evaluateRerankDecision(
      { ...ROUTING, instructions: "Prefer billing when unsure." },
      { protocol: "tei", baseUrl: BASE_URL, fetch: neverCalled },
    ).catch((e: unknown) => e);

    expect(err).toMatchObject({ reason: "choice_instructions" });
  });

  it.each([
    ["a boolean without context", { kind: "boolean", question: "Relevant?" }, {}, "context"],
    ["a boolean without a threshold", boolean(RELEVANT), {}, "booleanThreshold"],
    ["a threshold of 1", boolean(RELEVANT), { booleanThreshold: 1 }, "booleanThreshold"],
    ["a choice with one option", { ...ROUTING, options: ["only"] }, {}, "at least 2 options"],
    ["cohere without a model", ROUTING, { protocol: "cohere" }, "needs a model"],
    ["an unknown protocol", ROUTING, { protocol: "jina" }, "protocol must be"],
    ["a relative base URL", ROUTING, { baseUrl: "/rerank" }, "absolute URL"],
    ["a zero timeout", ROUTING, { timeoutMs: 0 }, "timeoutMs"],
  ] as const)("rejects %s as an invalid request", async (_name, question, extra, needle) => {
    const err = await evaluateRerankDecision(question as RerankDecisionQuestion, {
      protocol: "tei",
      baseUrl: BASE_URL,
      fetch: neverCalled,
      ...(extra as Partial<RerankDecisionOptions>),
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(DecisionRequestError);
    expect((err as Error).message).toContain(needle);
  });
});

describe("evaluateRerankDecision transport failures", () => {
  it("fails with rerank_timeout when the server does not answer within timeoutMs", async () => {
    const hang: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });

    const err = await evaluateRerankDecision(ROUTING, {
      protocol: "tei",
      baseUrl: BASE_URL,
      timeoutMs: 20,
      fetch: hang,
    }).catch((e: unknown) => e);

    expect(err).toMatchObject({ reason: "timeout", code: "rerank_timeout", isRetryable: true });
    expect((err as Error).message).toContain("no full response within 20 ms");
  });

  it("fails with rerank_cancelled when the caller aborts, and sends nothing if already aborted", async () => {
    const controller = new AbortController();
    const hang: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        controller.abort();
      });
    const during = await evaluateRerankDecision(ROUTING, {
      protocol: "tei",
      baseUrl: BASE_URL,
      signal: controller.signal,
      fetch: hang,
    }).catch((e: unknown) => e);
    let calls = 0;
    const before = await evaluateRerankDecision(ROUTING, {
      protocol: "tei",
      baseUrl: BASE_URL,
      signal: controller.signal,
      fetch: async () => {
        calls += 1;
        return new Response("[]");
      },
    }).catch((e: unknown) => e);

    expect(during).toMatchObject({ reason: "cancelled", code: "rerank_cancelled" });
    expect(before).toMatchObject({ reason: "cancelled", isRetryable: false });
    expect(calls).toBe(0);
  });

  it("fails with rerank_network_error, keeping the cause, when the connection fails", async () => {
    const refused = new TypeError("fetch failed");
    const err = await evaluateRerankDecision(ROUTING, {
      protocol: "tei",
      baseUrl: BASE_URL,
      fetch: async () => {
        throw refused;
      },
    }).catch((e: unknown) => e);

    expect(err).toMatchObject({ reason: "network", isRetryable: true, cause: refused });
  });

  it.each([
    [429, true, "rate_limit"],
    [503, true, "server_error"],
    [401, false, "auth_failed"],
  ] as const)("maps HTTP %i to retryable=%s and code %s", async (status, retryable, code) => {
    const err = await evaluateRerankDecision(ROUTING, {
      protocol: "tei",
      baseUrl: BASE_URL,
      fetch: async () => new Response("nope", { status }),
    }).catch((e: unknown) => e);

    expect(err).toMatchObject({ isRetryable: retryable, metadata: { code } });
  });

  it("refuses a response that scores a document twice or leaves one out", async () => {
    const twice = [
      { index: 0, score: 0.4 },
      { index: 0, score: 0.3 },
      { index: 2, score: 0.1 },
    ];
    const err = await evaluateRerankDecision(ROUTING, {
      protocol: "tei",
      baseUrl: BASE_URL,
      fetch: async () => new Response(JSON.stringify(twice)),
    }).catch((e: unknown) => e);

    expect(err).toMatchObject({ reason: "invalid_response" });
    expect((err as Error).message).toContain("index 0 scored twice");
  });
});
