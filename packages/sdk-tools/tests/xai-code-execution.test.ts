/**
 * `code_execution` (xAI server-side code interpreter) against a fake `fetch`.
 *
 * Success bodies are typed as `XaiResponsesResponse`, whose sources (xAI docs read 2026-12-01:
 * https://docs.grok.com/docs/guides/tools/code-execution-tool and
 * https://docs.grok.com/docs/api-reference) are listed in `src/xai-code-execution.ts`, so `tsc`
 * catches a fixture that drifts from the declared shape. Error bodies are payloads recorded from
 * `api.x.ai` on 2026-12-01 (`fixtures/xai-responses-recordings-2026-12-01`).
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { ConfigurationError } from "loopzero-sdk";
import { describe, expect, it } from "vitest";

import {
  createXaiCodeExecutionTool,
  XAI_CODE_EXECUTION_DEFAULT_MODEL,
  XAI_RESPONSES_ENDPOINT,
  type XaiCodeExecutionRequestBody,
  type XaiErrorBody,
  type XaiResponsesResponse,
} from "../src/xai-code-execution.js";
import { headersOf, jsonResponse, type RecordedCall, runTool } from "./hub-recordings.js";

const KEY = "xai-test-key-not-real";
const RECORDINGS = join(import.meta.dirname, "fixtures", "xai-responses-recordings-2026-12-01");

function recordedError(name: string): XaiErrorBody {
  return JSON.parse(readFileSync(join(RECORDINGS, `${name}.json`), "utf8")) as XaiErrorBody;
}

function answer(overrides: Partial<XaiResponsesResponse> = {}): XaiResponsesResponse {
  return {
    id: "resp_0123",
    object: "response",
    created_at: 1_796_134_972,
    model: "grok-4.7",
    status: "completed",
    output: [
      { type: "reasoning", id: "rs_1", summary: [], status: "completed" },
      {
        type: "code_interpreter_call",
        id: "ci_1",
        status: "completed",
        code: "print(10000 * 1.05 ** 10)",
        outputs: [
          { type: "logs", logs: "16288.946267774418\n" },
          { type: "image", url: "https://files.x.ai/chart.png" },
        ],
      },
      {
        type: "message",
        role: "assistant",
        id: "msg_1",
        status: "completed",
        content: [
          { type: "output_text", text: "The balance after 10 years is " },
          { type: "output_text", text: "$16,288.95." },
        ],
      },
    ],
    usage: {
      input_tokens: 812,
      output_tokens: 96,
      total_tokens: 908,
      cost_in_usd_ticks: 123_456,
      server_side_tool_usage_details: { code_interpreter_calls: 1 },
    },
    incomplete_details: null,
    error: null,
    ...overrides,
  };
}

function fakeFetch(respond: () => Response | Promise<Response>) {
  const calls: RecordedCall[] = [];
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return respond();
  };
  return { calls, fetchImpl: fetchImpl as typeof fetch };
}

function tool(
  fetchImpl: typeof fetch,
  extra: Partial<Parameters<typeof createXaiCodeExecutionTool>[0]> = {},
) {
  let clock = 1_000;
  return createXaiCodeExecutionTool({
    apiKey: KEY,
    fetchImpl,
    now: () => {
      clock += 250;
      return clock;
    },
    ...extra,
  });
}

describe("createXaiCodeExecutionTool construction", () => {
  it("refuses_to_build_without_an_api_key_and_never_reads_the_environment", () => {
    const previous = process.env.XAI_API_KEY;
    process.env.XAI_API_KEY = "xai-from-env";
    try {
      expect(() => createXaiCodeExecutionTool({ apiKey: "" })).toThrow(ConfigurationError);
      expect(() => createXaiCodeExecutionTool({ apiKey: "  " })).toThrow(/apiKey is required/);
      expect(() =>
        createXaiCodeExecutionTool({} as Parameters<typeof createXaiCodeExecutionTool>[0]),
      ).toThrow(expect.objectContaining({ code: "no_api_key" }));
    } finally {
      if (previous === undefined) delete process.env.XAI_API_KEY;
      else process.env.XAI_API_KEY = previous;
    }
  });

  it("rejects_a_non_positive_numeric_option_naming_it", () => {
    expect(() => createXaiCodeExecutionTool({ apiKey: KEY, maxTurns: 0 })).toThrow(
      /maxTurns must be a positive integer/,
    );
    expect(() => createXaiCodeExecutionTool({ apiKey: KEY, timeoutMs: 1.5 })).toThrow(RangeError);
  });

  it("is_named_code_execution_by_default", () => {
    const { fetchImpl } = fakeFetch(() => jsonResponse(answer()));
    expect(tool(fetchImpl).name).toBe("code_execution");
  });
});

describe("code_execution request", () => {
  it("posts_the_task_to_the_responses_endpoint_with_the_code_interpreter_tool", async () => {
    const { calls, fetchImpl } = fakeFetch(() => jsonResponse(answer()));

    await runTool(tool(fetchImpl, { maxTurns: 3 }), { task: "  compound interest of 10000  " });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(XAI_RESPONSES_ENDPOINT);
    expect(calls[0]?.init?.method).toBe("POST");
    expect(calls[0]?.init?.redirect).toBe("manual");
    expect(headersOf(calls[0])).toMatchObject({
      authorization: `Bearer ${KEY}`,
      "content-type": "application/json",
    });
    const body = JSON.parse(String(calls[0]?.init?.body)) as XaiCodeExecutionRequestBody;
    expect(body).toEqual({
      model: XAI_CODE_EXECUTION_DEFAULT_MODEL,
      input: [{ role: "user", content: "compound interest of 10000" }],
      tools: [{ type: "code_interpreter" }],
      store: false,
      max_turns: 3,
    });
  });

  it("omits_max_turns_and_uses_the_configured_model", async () => {
    const { calls, fetchImpl } = fakeFetch(() => jsonResponse(answer()));

    await runTool(tool(fetchImpl, { model: "grok-4.3" }), { task: "mean of 1 2 3" });

    const body = JSON.parse(String(calls[0]?.init?.body)) as Record<string, unknown>;
    expect(body.model).toBe("grok-4.3");
    expect(body).not.toHaveProperty("max_turns");
  });

  it("refuses_a_blank_task_without_calling_xai", async () => {
    const { calls, fetchImpl } = fakeFetch(() => jsonResponse(answer()));

    const { result } = await runTool(tool(fetchImpl), { task: "   " });

    expect(result).toEqual({
      ok: false,
      error: "invalid_arguments",
      reason: "task must not be blank",
    });
    expect(calls).toHaveLength(0);
  });
});

describe("code_execution answer mapping", () => {
  it("returns_the_answer_the_code_its_logs_images_and_usage", async () => {
    const { fetchImpl } = fakeFetch(() => jsonResponse(answer()));

    const { result } = await runTool(tool(fetchImpl), { task: "compound interest" });

    expect(result).toEqual({
      ok: true,
      provider: "xai",
      model: "grok-4.7",
      response_id: "resp_0123",
      answer: "The balance after 10 years is $16,288.95.",
      answer_truncated: false,
      used_code_execution: true,
      code_runs: [
        {
          id: "ci_1",
          status: "completed",
          code: "print(10000 * 1.05 ** 10)",
          logs: "16288.946267774418\n",
          logs_truncated: false,
          images: ["https://files.x.ai/chart.png"],
        },
      ],
      usage: {
        input_tokens: 812,
        output_tokens: 96,
        code_interpreter_calls: 1,
        cost_in_usd_ticks: 123_456,
      },
      took_ms: 250,
    });
  });

  it("answers_without_code_runs_when_the_model_did_not_run_the_interpreter", async () => {
    const plain = answer({
      output: [
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "2" }],
        },
      ],
      usage: { input_tokens: 10, output_tokens: 1 },
    });
    const { fetchImpl } = fakeFetch(() => jsonResponse(plain));

    const { result } = await runTool(tool(fetchImpl), { task: "1+1" });

    expect(result).toMatchObject({
      ok: true,
      answer: "2",
      used_code_execution: false,
      code_runs: [],
      usage: {
        input_tokens: 10,
        output_tokens: 1,
        code_interpreter_calls: null,
        cost_in_usd_ticks: null,
      },
    });
  });

  it("tolerates_an_interpreter_run_whose_outputs_xai_left_out", async () => {
    const bare = answer();
    bare.output = [
      {
        type: "code_interpreter_call",
        id: "ci_2",
        status: "completed",
        code: "x = 1",
        outputs: null,
      },
      ...bare.output.filter((item) => item.type === "message"),
    ];
    const { fetchImpl } = fakeFetch(() => jsonResponse(bare));

    const { result } = await runTool(tool(fetchImpl), { task: "set x" });

    expect(result.code_runs).toEqual([
      {
        id: "ci_2",
        status: "completed",
        code: "x = 1",
        logs: "",
        logs_truncated: false,
        images: [],
      },
    ]);
  });

  it("cuts_long_answers_and_logs_and_says_so", async () => {
    const long = answer();
    long.output = [
      {
        type: "code_interpreter_call",
        id: "ci_3",
        status: "completed",
        code: "print('y' * 50)",
        outputs: [{ type: "logs", logs: "y".repeat(50) }],
      },
      {
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: "z".repeat(40) }],
      },
    ];
    const { fetchImpl } = fakeFetch(() => jsonResponse(long));

    const { result } = await runTool(tool(fetchImpl, { maxAnswerChars: 10, maxLogChars: 5 }), {
      task: "long",
    });

    expect(result).toMatchObject({ answer: "z".repeat(10), answer_truncated: true });
    expect(result.code_runs).toEqual([
      expect.objectContaining({ logs: "yyyyy", logs_truncated: true }),
    ]);
  });
});

describe("code_execution failures", () => {
  it("reports_the_recorded_wrong_key_answer_as_unauthorized_with_the_xai_body", async () => {
    const { fetchImpl } = fakeFetch(() => jsonResponse(recordedError("xai-wrong-key"), 400));

    const { raw, result } = await runTool(tool(fetchImpl), { task: "1+1" });

    expect(result).toEqual({
      ok: false,
      error: "unauthorized",
      provider: "xai",
      model: XAI_CODE_EXECUTION_DEFAULT_MODEL,
      status: 400,
      xai_code: "invalid-argument",
      xai_error: "Incorrect API key provided. You can obtain an API key from https://console.x.ai.",
    });
    expect(raw).not.toContain(KEY);
  });

  it("reports_the_recorded_malformed_request_answer_as_invalid_request", async () => {
    const { fetchImpl } = fakeFetch(() => jsonResponse(recordedError("xai-missing-input"), 422));

    const { result } = await runTool(tool(fetchImpl), { task: "1+1" });

    expect(result).toMatchObject({
      ok: false,
      error: "invalid_request",
      status: 422,
      xai_error: "Failed to deserialize the JSON body into the target type: missing field `input`",
    });
    expect(result).not.toHaveProperty("xai_code");
  });

  it.each([
    [401, "unauthorized"],
    [403, "forbidden"],
    [404, "not_found"],
    [500, "upstream_error"],
    [503, "upstream_error"],
  ])("maps_http_%i_to_%s", async (status, code) => {
    const body: XaiErrorBody = { code: "some-code", error: "upstream said no" };
    const { fetchImpl } = fakeFetch(() => jsonResponse(body, status));

    const { result } = await runTool(tool(fetchImpl), { task: "1+1" });

    expect(result).toMatchObject({ ok: false, error: code, status, xai_code: "some-code" });
  });

  it("reports_rate_limited_with_retry_after_seconds", async () => {
    const body: XaiErrorBody = { code: "resource-exhausted", error: "Rate limit exceeded" };
    const { fetchImpl } = fakeFetch(() => jsonResponse(body, 429, { "retry-after": "17" }));

    const { result } = await runTool(tool(fetchImpl), { task: "1+1" });

    expect(result).toMatchObject({
      ok: false,
      error: "rate_limited",
      status: 429,
      retry_after_seconds: 17,
    });
  });

  it("refuses_to_follow_a_redirect_that_would_carry_the_key", async () => {
    const { calls, fetchImpl } = fakeFetch(
      () =>
        new Response(null, { status: 307, headers: { location: "https://elsewhere.example/" } }),
    );

    const { result } = await runTool(tool(fetchImpl), { task: "1+1" });

    expect(result).toMatchObject({ ok: false, error: "redirect_blocked", status: 307 });
    expect(calls).toHaveLength(1);
  });

  it("reports_an_incomplete_response_with_its_reason", async () => {
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse(
        answer({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }),
      ),
    );

    const { result } = await runTool(tool(fetchImpl), { task: "1+1" });

    expect(result).toMatchObject({
      ok: false,
      error: "incomplete_response",
      response_status: "incomplete",
      reason: "max_output_tokens",
    });
  });

  it("reports_an_error_object_inside_a_200_answer", async () => {
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse(answer({ error: { code: "sandbox_failed", message: "interpreter crashed" } })),
    );

    const { result } = await runTool(tool(fetchImpl), { task: "1+1" });

    expect(result).toMatchObject({
      ok: false,
      error: "upstream_error",
      xai_code: "sandbox_failed",
      xai_error: "interpreter crashed",
    });
  });

  it("reports_empty_answer_when_there_is_neither_text_nor_a_run", async () => {
    const { fetchImpl } = fakeFetch(() => jsonResponse(answer({ output: [] })));

    const { result } = await runTool(tool(fetchImpl), { task: "1+1" });

    expect(result).toMatchObject({ ok: false, error: "empty_answer" });
  });

  it("reports_invalid_response_for_a_body_that_is_not_json", async () => {
    const { fetchImpl } = fakeFetch(() => new Response("<html>gateway</html>", { status: 200 }));

    const { result } = await runTool(tool(fetchImpl), { task: "1+1" });

    expect(result).toMatchObject({
      ok: false,
      error: "invalid_response",
      reason: "body is not JSON",
    });
  });

  it("reports_too_large_for_a_body_over_the_limit", async () => {
    const { fetchImpl } = fakeFetch(() => jsonResponse(answer()));

    const { result } = await runTool(tool(fetchImpl, { maxResponseBytes: 64 }), { task: "1+1" });

    expect(result).toMatchObject({ ok: false, error: "too_large", limit: 64 });
  });

  it("reports_timeout_when_xai_does_not_answer_in_time", async () => {
    const fetchImpl = ((_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      })) as typeof fetch;

    const { result } = await runTool(tool(fetchImpl, { timeoutMs: 20 }), { task: "1+1" });

    expect(result).toMatchObject({ ok: false, error: "timeout", timeout_ms: 20 });
  });

  it("reports_aborted_when_the_run_is_cancelled", async () => {
    const controller = new AbortController();
    const fetchImpl = ((_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        );
        controller.abort();
      })) as typeof fetch;

    const { result } = await runTool(tool(fetchImpl), { task: "1+1" }, controller.signal);

    expect(result).toMatchObject({ ok: false, error: "aborted" });
  });

  it("reports_fetch_failed_on_a_network_error", async () => {
    const fetchImpl = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;

    const { result } = await runTool(tool(fetchImpl), { task: "1+1" });

    expect(result).toMatchObject({ ok: false, error: "fetch_failed", error_name: "TypeError" });
  });
});
