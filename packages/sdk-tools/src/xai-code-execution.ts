/**
 * Subpath entry `loopzero-sdk-tools/xai-code-execution`: the `code_execution` tool, which sends an
 * analysis task to xAI's Responses API with the server-side `code_interpreter` tool enabled, so the
 * Python runs in xAI's sandbox and never on this machine. Parity target: OpenClaw's xAI
 * `code_execution` (`extensions/xai/code-execution.ts`, `docs/tools/code-execution.md`, read
 * 2026-12-01). This is our own design: an explicit key, an injectable fetch and typed results.
 *
 * Sources, read 2026-12-01:
 *   - Request: https://docs.grok.com/docs/guides/tools/code-execution-tool (`POST
 *     https://api.x.ai/v1/responses`, body `{ model, input: [{ role: "user", content }], tools:
 *     [{ type: "code_interpreter" }] }`, example model `grok-4.7`; Python only, no network, no
 *     state kept between requests).
 *   - Response object and `max_turns`, `store`, `usage.cost_in_usd_ticks`,
 *     `usage.server_side_tool_usage_details.code_interpreter_calls`:
 *     https://docs.grok.com/docs/api-reference (Responses API, `POST /v1/responses`).
 *   - Pricing: https://docs.x.ai/developers/pricing lists code execution at $5 per 1,000 tool calls,
 *     on top of the model's input and output tokens. Every call of this tool can cost money.
 *   - The `code_interpreter_call` output item (`id`, `code`, `status`, `outputs` of `{ type: "logs",
 *     logs }` or `{ type: "image", url }`) is not described on xAI's pages; its shape is the
 *     OpenAI-compatible Responses item as typed by the `xai-openapi` crate
 *     (https://docs.rs/xai-openapi/0.1.0/src/xai_openapi/tools.rs.html). Every field of it is read
 *     defensively, and the interpreter's stdout and stderr arrive merged in `logs`.
 *   - Error body: recorded from `api.x.ai` on 2026-12-01 (see
 *     `tests/fixtures/xai-responses-recordings-2026-12-01`): `{ code?, error }`, e.g. a wrong key
 *     answers 400 `{"code":"invalid-argument","error":"Incorrect API key provided. ..."}`.
 *
 * Return shape (always a JSON string):
 *   - `{ ok: true, provider: "xai", model, response_id, answer, answer_truncated,
 *        used_code_execution, code_runs: [{ id, status, code, logs, logs_truncated, images }],
 *        usage: { input_tokens, output_tokens, code_interpreter_calls, cost_in_usd_ticks },
 *        took_ms }`
 *   - `{ ok: false, error, ... }` with `error` one of `invalid_arguments`, `unauthorized`,
 *     `forbidden`, `not_found`, `invalid_request`, `rate_limited`, `upstream_error`,
 *     `redirect_blocked`, `timeout`, `aborted`, `fetch_failed`, `too_large`, `invalid_response`,
 *     `incomplete_response`, `empty_answer`. HTTP failures carry `status`, `xai_code` and
 *     `xai_error` from xAI's body. The API key is never part of a result.
 */

import type { CustomTool } from "loopzero-sdk";

import { ConfigurationError, Tool } from "loopzero-sdk";
import { z } from "zod";

import {
  ApiRequestFailure,
  cutText,
  readCappedText,
  requirePositiveInteger,
  requireUsableToken,
} from "./internal/fixed-origin-client.js";
import { isRecord, type JsonRecord, num, str } from "./internal/json-fields.js";

const FACTORY = "createXaiCodeExecutionTool";
/** The fixed xAI Responses endpoint. The model never chooses the host. */
export const XAI_RESPONSES_ENDPOINT = "https://api.x.ai/v1/responses";
/** The model xAI's code execution guide uses in its examples. */
export const XAI_CODE_EXECUTION_DEFAULT_MODEL = "grok-4.7";
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_ANSWER_CHARS = 20_000;
const DEFAULT_MAX_LOG_CHARS = 8_000;
const MAX_TASK_CHARS = 100_000;
const MAX_CODE_RUNS = 20;
const MAX_IMAGES_PER_RUN = 10;
const ERROR_BODY_BYTES = 16_384;
const ERROR_TEXT_CHARS = 500;

// ---- Wire types (sources in the file header) ----

/** The body this tool posts to `POST /v1/responses`. */
export interface XaiCodeExecutionRequestBody {
  model: string;
  input: Array<{ role: "user"; content: string }>;
  tools: Array<{ type: "code_interpreter" }>;
  /** `false`: xAI keeps no copy of the input and output for later retrieval. */
  store: false;
  /** Cap on the agentic tool-calling turns; xAI applies its own cap when absent. */
  max_turns?: number;
}

/** One output of a `code_interpreter_call`: interpreter logs (stdout and stderr) or an image. */
export type XaiCodeInterpreterOutput =
  | { type: "logs"; logs: string }
  | { type: "image"; url: string };

/** The output item recording one run of the sandboxed interpreter. */
export interface XaiCodeInterpreterCallItem {
  type: "code_interpreter_call";
  id?: string;
  code?: string | null;
  status?: string;
  outputs?: XaiCodeInterpreterOutput[] | null;
}

/** A text block of an assistant message. */
export interface XaiOutputTextBlock {
  type: "output_text";
  text: string;
  annotations?: Array<{ type: string; url?: string }>;
}

/** The assistant message carrying the final answer. */
export interface XaiMessageItem {
  type: "message";
  role: "assistant";
  id?: string;
  status?: string;
  content: XaiOutputTextBlock[];
}

/** A reasoning item; this tool ignores its content. */
export interface XaiReasoningItem {
  type: "reasoning";
  id?: string;
  summary?: Array<{ type: string; text: string }>;
  status?: string;
}

/** One item of the Responses API `output` array: a message, a code interpreter call or reasoning. */
export type XaiResponseOutputItem = XaiMessageItem | XaiCodeInterpreterCallItem | XaiReasoningItem;

/** The fields of the Responses API answer this tool reads. */
export interface XaiResponsesResponse {
  id: string;
  object: "response";
  created_at: number;
  model: string;
  status: "completed" | "in_progress" | "incomplete";
  output: XaiResponseOutputItem[];
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
    cost_in_usd_ticks?: number;
    server_side_tool_usage_details?: { code_interpreter_calls?: number };
  };
  incomplete_details?: { reason?: string } | null;
  error?: { code?: string; message?: string } | null;
}

/** The body xAI sends with a non-2xx status (recorded 2026-12-01). */
export interface XaiErrorBody {
  code?: string;
  error: string;
}

// ---- Options ----

/** Options for {@link createXaiCodeExecutionTool}. `apiKey` is required. */
export interface CreateXaiCodeExecutionToolOptions {
  /**
   * xAI API key. Required and never read from the environment, so the caller decides who pays for
   * each call. Sent only to `https://api.x.ai`, never returned or logged.
   */
  apiKey: string;
  /** xAI model that runs the task. Default {@link XAI_CODE_EXECUTION_DEFAULT_MODEL}. */
  model?: string;
  /** Cap on xAI's internal tool turns per call (`max_turns`). Default: xAI's own cap. */
  maxTurns?: number;
  /** Timeout for the whole request, body included, in ms. Default 30000. */
  timeoutMs?: number;
  /** Largest response body accepted, in bytes. Default 4 MiB. */
  maxResponseBytes?: number;
  /** Longest answer text returned, in code points. Default 20000. */
  maxAnswerChars?: number;
  /** Longest log text returned per interpreter run, in code points. Default 8000. */
  maxLogChars?: number;
  /** Fetch implementation with the global `fetch` signature (injectable for tests). */
  fetchImpl?: typeof fetch;
  /** Clock used for `took_ms` (injectable). Default `Date.now`. */
  now?: () => number;
  /** Name exposed to the model. Default `code_execution`. */
  name?: string;
  /** Description exposed to the model. */
  description?: string;
}

// ---- Failures ----

/** Stable failure codes of the `code_execution` tool. */
export type XaiCodeExecutionFailureCode =
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "invalid_request"
  | "rate_limited"
  | "upstream_error"
  | "redirect_blocked"
  | "timeout"
  | "aborted"
  | "fetch_failed"
  | "too_large"
  | "invalid_response"
  | "incomplete_response"
  | "empty_answer";

type FailureDetail = Record<string, string | number | boolean | null>;

/** A typed failure of one xAI call. The tool turns it into `{ ok: false, error: code, ...detail }`. */
export class XaiCodeExecutionFailure extends Error {
  override readonly name = "XaiCodeExecutionFailure";
  constructor(
    readonly code: XaiCodeExecutionFailureCode,
    readonly detail: FailureDetail = {},
  ) {
    super(
      `xAI code execution failed: ${code}${Object.keys(detail).length > 0 ? ` ${JSON.stringify(detail)}` : ""}`,
    );
  }
}

function errorBodyFields(bodyText: string): FailureDetail {
  try {
    const body = JSON.parse(bodyText) as Partial<XaiErrorBody> | null;
    const fields: FailureDetail = {};
    if (typeof body?.code === "string") fields.xai_code = body.code.slice(0, 64);
    if (typeof body?.error === "string") fields.xai_error = body.error.slice(0, ERROR_TEXT_CHARS);
    return fields;
  } catch {
    return bodyText.trim() === "" ? {} : { xai_error: bodyText.slice(0, ERROR_TEXT_CHARS) };
  }
}

/**
 * Map a non-2xx xAI answer to a failure. A wrong key answers 400 `invalid-argument` with a message
 * naming the API key (recorded 2026-12-01), so that case is `unauthorized` like a 401.
 */
export function classifyXaiResponse(
  status: number,
  headers: Headers,
  bodyText: string,
): XaiCodeExecutionFailure {
  const fields = errorBodyFields(bodyText);
  const detail: FailureDetail = { status, ...fields };
  if (status === 429) return rateLimited(headers, detail);
  const namesTheKey = status === 400 && /api key/i.test(String(fields.xai_error ?? ""));
  const code = namesTheKey ? "unauthorized" : (STATUS_CODES[status] ?? "upstream_error");
  return new XaiCodeExecutionFailure(code, detail);
}

const STATUS_CODES: Readonly<Record<number, XaiCodeExecutionFailureCode>> = {
  400: "invalid_request",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  422: "invalid_request",
};

function rateLimited(headers: Headers, detail: FailureDetail): XaiCodeExecutionFailure {
  const retryAfter = headers.get("retry-after")?.trim() ?? "";
  return new XaiCodeExecutionFailure(
    "rate_limited",
    /^\d+$/.test(retryAfter) ? { ...detail, retry_after_seconds: Number(retryAfter) } : detail,
  );
}

// ---- Mapping a successful answer ----

interface CodeRun {
  id: string | null;
  status: string | null;
  code: string | null;
  logs: string;
  logs_truncated: boolean;
  images: string[];
}

function outputsOf(item: JsonRecord): JsonRecord[] {
  return Array.isArray(item.outputs) ? item.outputs.filter(isRecord) : [];
}

function codeRun(item: JsonRecord, maxLogChars: number): CodeRun {
  const outputs = outputsOf(item);
  const logs = cutText(
    outputs
      .filter((output) => output.type === "logs")
      .map((output) => str(output.logs) ?? "")
      .join(""),
    maxLogChars,
  );
  const images = outputs
    .filter((output) => output.type === "image")
    .map((output) => str(output.url))
    .filter((url): url is string => url !== null)
    .slice(0, MAX_IMAGES_PER_RUN);
  return {
    id: str(item.id),
    status: str(item.status),
    code: str(item.code),
    logs: logs.text,
    logs_truncated: logs.truncated,
    images,
  };
}

function messageText(item: JsonRecord): string {
  if (item.type !== "message" || !Array.isArray(item.content)) return "";
  return item.content
    .filter(isRecord)
    .filter((block) => block.type === "output_text")
    .map((block) => str(block.text) ?? "")
    .join("");
}

function answerText(output: unknown[]): string {
  return output.filter(isRecord).map(messageText).join("");
}

interface MapLimits {
  maxAnswerChars: number;
  maxLogChars: number;
}

/** Throw the typed failure a 2xx body describes: no output, an error object, or not completed. */
function requireCompleted(value: unknown): JsonRecord & { output: unknown[] } {
  if (!isRecord(value) || !Array.isArray(value.output)) {
    throw new XaiCodeExecutionFailure("invalid_response", { reason: "answer has no output list" });
  }
  if (isRecord(value.error)) {
    throw new XaiCodeExecutionFailure("upstream_error", {
      xai_code: str(value.error.code),
      xai_error: str(value.error.message)?.slice(0, ERROR_TEXT_CHARS) ?? null,
    });
  }
  if (value.status !== "completed") {
    const details = isRecord(value.incomplete_details) ? value.incomplete_details : {};
    throw new XaiCodeExecutionFailure("incomplete_response", {
      response_status: str(value.status),
      reason: str(details.reason),
    });
  }
  return value as JsonRecord & { output: unknown[] };
}

function usageOf(value: JsonRecord) {
  const usage = isRecord(value.usage) ? value.usage : {};
  const toolUsage = isRecord(usage.server_side_tool_usage_details)
    ? usage.server_side_tool_usage_details
    : {};
  return {
    input_tokens: num(usage.input_tokens),
    output_tokens: num(usage.output_tokens),
    code_interpreter_calls: num(toolUsage.code_interpreter_calls),
    cost_in_usd_ticks: num(usage.cost_in_usd_ticks),
  };
}

/** Turn a parsed 2xx body into the tool's success fields, or throw a typed failure. */
export function mapXaiCodeExecutionResponse(value: unknown, limits: MapLimits) {
  const response = requireCompleted(value);
  const runs = response.output
    .filter(isRecord)
    .filter((item) => item.type === "code_interpreter_call")
    .slice(0, MAX_CODE_RUNS)
    .map((item) => codeRun(item, limits.maxLogChars));
  const answer = cutText(answerText(response.output), limits.maxAnswerChars);
  if (answer.text === "" && runs.length === 0) {
    throw new XaiCodeExecutionFailure("empty_answer", {
      reason: "no answer text and no interpreter run",
    });
  }
  return {
    response_id: str(response.id),
    model: str(response.model),
    answer: answer.text,
    answer_truncated: answer.truncated,
    used_code_execution: runs.length > 0,
    code_runs: runs,
    usage: usageOf(response),
  };
}

// ---- Transport ----

interface Settings {
  apiKey: string;
  model: string;
  maxTurns: number | undefined;
  timeoutMs: number;
  maxResponseBytes: number;
  fetchImpl: typeof fetch;
}

function transportFailure(
  err: unknown,
  timeout: AbortSignal,
  timeoutMs: number,
): XaiCodeExecutionFailure {
  if (err instanceof XaiCodeExecutionFailure) return err;
  if (timeout.aborted) return new XaiCodeExecutionFailure("timeout", { timeout_ms: timeoutMs });
  const name = (err as { name?: unknown } | null)?.name;
  if (name === "AbortError") return new XaiCodeExecutionFailure("aborted");
  // readCappedText refuses an oversized body with the shared client's failure type.
  if (err instanceof ApiRequestFailure) return new XaiCodeExecutionFailure("too_large", err.detail);
  return new XaiCodeExecutionFailure("fetch_failed", {
    error_name: typeof name === "string" ? name : "unknown",
  });
}

async function readErrorBody(response: Response): Promise<string> {
  try {
    return await readCappedText(response, ERROR_BODY_BYTES);
  } catch (err) {
    // An error body over the cap is dropped; the status alone still classifies the failure.
    if (err instanceof ApiRequestFailure) return "";
    throw err;
  }
}

async function postTask(
  settings: Settings,
  task: string,
  runSignal: AbortSignal | undefined,
): Promise<unknown> {
  const body: XaiCodeExecutionRequestBody = {
    model: settings.model,
    input: [{ role: "user", content: task }],
    tools: [{ type: "code_interpreter" }],
    store: false,
    ...(settings.maxTurns === undefined ? {} : { max_turns: settings.maxTurns }),
  };
  const timeout = AbortSignal.timeout(settings.timeoutMs);
  const signal = runSignal === undefined ? timeout : AbortSignal.any([timeout, runSignal]);
  try {
    const response = await settings.fetchImpl(XAI_RESPONSES_ENDPOINT, {
      method: "POST",
      // A redirect would carry the key to wherever it points, so none is followed.
      redirect: "manual",
      signal,
      headers: {
        authorization: `Bearer ${settings.apiKey}`,
        "content-type": "application/json",
        accept: "application/json",
        "user-agent": "loopzero-sdk-tools",
      },
      body: JSON.stringify(body),
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw new XaiCodeExecutionFailure("redirect_blocked", { status: response.status });
    }
    if (response.status < 200 || response.status >= 300) {
      throw classifyXaiResponse(response.status, response.headers, await readErrorBody(response));
    }
    const text = await readCappedText(response, settings.maxResponseBytes);
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new XaiCodeExecutionFailure("invalid_response", { reason: "body is not JSON" });
    }
  } catch (err) {
    throw transportFailure(err, timeout, settings.timeoutMs);
  }
}

// ---- Tool ----

const inputSchema = z.object({
  task: z
    .string()
    .max(MAX_TASK_CHARS)
    .describe(
      "The full analysis task, with every piece of data it needs written inline. The sandbox cannot read local files or the network.",
    ),
});

function describe(model: string): string {
  return (
    `Run Python analysis in xAI's remote sandbox (model ${model}). Use it for calculations, statistics, ` +
    "tabulation and chart-style analysis. Pass one task with all the data inline: the sandbox has no " +
    "access to this machine, its files or the network, and keeps nothing between calls. Each call is " +
    "billed by xAI. Returns answer, code_runs (code, logs with stdout and stderr, image URLs) and usage. " +
    "Failures are { ok: false, error } with error unauthorized, rate_limited, timeout, invalid_request, " +
    "incomplete_response or another stable code."
  );
}

/**
 * Build the `code_execution` tool backed by xAI's server-side code interpreter.
 *
 * Throws `ConfigurationError` (code `no_api_key`) when `apiKey` is missing or blank, and
 * `RangeError` for a key with a control character or a non-positive or fractional numeric option.
 * After construction every failure is a typed `{ ok: false, error }` result.
 */
export function createXaiCodeExecutionTool(opts: CreateXaiCodeExecutionToolOptions): CustomTool {
  const settings = buildSettings(opts);
  const limits: MapLimits = {
    maxAnswerChars: requirePositiveInteger(
      FACTORY,
      "maxAnswerChars",
      opts.maxAnswerChars ?? DEFAULT_MAX_ANSWER_CHARS,
    ),
    maxLogChars: requirePositiveInteger(
      FACTORY,
      "maxLogChars",
      opts.maxLogChars ?? DEFAULT_MAX_LOG_CHARS,
    ),
  };
  const now = opts.now ?? Date.now;
  return Tool.create({
    name: opts.name ?? "code_execution",
    description: opts.description ?? describe(settings.model),
    inputSchema,
    handler: async (input, ctx) => {
      const task = input.task.trim();
      if (task === "") {
        return JSON.stringify({
          ok: false,
          error: "invalid_arguments",
          reason: "task must not be blank",
        });
      }
      const startedAt = now();
      try {
        const mapped = mapXaiCodeExecutionResponse(
          await postTask(settings, task, ctx?.signal),
          limits,
        );
        return JSON.stringify({
          ok: true,
          provider: "xai",
          ...mapped,
          model: mapped.model ?? settings.model,
          took_ms: now() - startedAt,
        });
      } catch (err) {
        if (!(err instanceof XaiCodeExecutionFailure)) throw err;
        return JSON.stringify({
          ok: false,
          error: err.code,
          provider: "xai",
          model: settings.model,
          ...err.detail,
        });
      }
    },
  });
}

function buildSettings(opts: CreateXaiCodeExecutionToolOptions): Settings {
  if (typeof opts?.apiKey !== "string" || opts.apiKey.trim() === "") {
    throw new ConfigurationError(
      `${FACTORY}: apiKey is required (an xAI API key; it is never read from the environment)`,
      { code: "no_api_key" },
    );
  }
  const model = opts.model ?? XAI_CODE_EXECUTION_DEFAULT_MODEL;
  if (model.trim() === "") throw new RangeError(`${FACTORY}: model must be non-blank`);
  return {
    apiKey: requireUsableToken(FACTORY, opts.apiKey),
    model,
    maxTurns:
      opts.maxTurns === undefined
        ? undefined
        : requirePositiveInteger(FACTORY, "maxTurns", opts.maxTurns),
    timeoutMs: requirePositiveInteger(FACTORY, "timeoutMs", opts.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    maxResponseBytes: requirePositiveInteger(
      FACTORY,
      "maxResponseBytes",
      opts.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES,
    ),
    fetchImpl: opts.fetchImpl ?? fetch,
  };
}
