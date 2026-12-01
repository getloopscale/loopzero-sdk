/**
 * `evaluateRerankDecision`: answer a boolean or choice decision question with a reranker, a server
 * that scores how relevant each of several documents is to one query, behind `<baseUrl>/rerank`.
 * One HTTP request per question, no language model, no retries: the scores are deterministic for a
 * given server, so asking again would get the same answer.
 *
 * The wire shape is chosen by `protocol` (`"tei"` or `"cohere"`), never guessed from a rejected
 * request. The answer carries the raw scores and no confidence; `RerankDecisionResult` says why.
 */

import { DecisionRequestError } from "./decision-evaluation.js";
import type { ErrorCode } from "./errors-base.js";
import { LoopZeroAgentError } from "./errors-base.js";
import { decisionRequestProblem } from "./internal/decision/decision-contract.js";
import {
  planRerankCall,
  type RerankPlan,
  readRerankScores,
  rerankAnswer,
  rerankRequestBody,
} from "./internal/decision/rerank-codec.js";
import { boundFetch } from "./internal/runtime-fetch.js";
import { trimTrailingSlashes } from "./internal/trim-trailing-slashes.js";
import type { DecisionValue } from "./types/decision.js";
import type {
  RerankBackendFailure,
  RerankDecisionOptions,
  RerankDecisionQuestion,
  RerankDecisionResult,
  RerankFailureReason,
  RerankProtocol,
  RerankUnsupportedReason,
} from "./types/rerank-decision.js";

/**
 * The question is valid but a reranker cannot answer it: a score question, or a choice with
 * instructions. Thrown before any request. Code `rerank_unsupported_question`.
 *
 * @public
 */
export class RerankUnsupportedQuestionError extends LoopZeroAgentError {
  override readonly name: string = "RerankUnsupportedQuestionError";
  constructor(
    readonly reason: RerankUnsupportedReason,
    readonly detail: string,
  ) {
    super(`rerank decision cannot answer this question (${reason}): ${detail}`, {
      code: "rerank_unsupported_question",
      isRetryable: false,
    });
  }
}

// Each code as a `code:` literal so tools/generate-error-codes.mjs lists it in docs/error-codes.md.
const FAILURE_CODES: Record<RerankFailureReason, { code: string }> = {
  http_status: { code: "rerank_http_error" },
  timeout: { code: "rerank_timeout" },
  network: { code: "rerank_network_error" },
  invalid_response: { code: "rerank_invalid_response" },
  cancelled: { code: "rerank_cancelled" },
};

const MAX_ERROR_BODY_CHARS = 2048;

function providerErrorCode(reason: RerankFailureReason, statusCode?: number): ErrorCode {
  if (reason === "timeout") return "timeout";
  if (reason === "network") return "network";
  if (statusCode === 401 || statusCode === 403) return "auth_failed";
  if (statusCode === 429) return "rate_limit";
  if (statusCode !== undefined && statusCode >= 500) return "server_error";
  if (statusCode !== undefined && statusCode >= 400) return "invalid_request";
  return "unknown";
}

function isRetryableFailure(reason: RerankFailureReason, statusCode?: number): boolean {
  if (reason === "timeout" || reason === "network") return true;
  if (reason !== "http_status" || statusCode === undefined) return false;
  return statusCode === 408 || statusCode === 429 || statusCode >= 500;
}

/**
 * The rerank request failed: a non-2xx status, a timeout, a network failure, a body that is not
 * the protocol's shape (or has a score outside 0..1), or the caller's cancellation. Codes
 * `rerank_http_error`, `rerank_timeout`, `rerank_network_error`, `rerank_invalid_response`,
 * `rerank_cancelled`. `metadata` names the endpoint, and `body` holds the start of the server's
 * response when there was one.
 *
 * @public
 */
export class RerankBackendError extends LoopZeroAgentError {
  override readonly name: string = "RerankBackendError";
  readonly reason: RerankFailureReason;
  readonly endpoint: string;
  readonly protocol: RerankProtocol;
  readonly detail: string;
  readonly statusCode?: number;
  readonly body?: string;
  constructor(failure: RerankBackendFailure) {
    const { reason, endpoint, protocol, detail, statusCode, body, cause } = failure;
    super(`rerank request to ${endpoint} failed (${reason}): ${detail}`, {
      code: FAILURE_CODES[reason].code,
      isRetryable: isRetryableFailure(reason, statusCode),
      cause,
      metadata: {
        provider: `rerank-${protocol}`,
        endpoint,
        code: providerErrorCode(reason, statusCode),
        ...(statusCode !== undefined ? { statusCode } : {}),
        ...(body !== undefined ? { raw: body } : {}),
      },
    });
    this.reason = reason;
    this.endpoint = endpoint;
    this.protocol = protocol;
    this.detail = detail;
    if (statusCode !== undefined) this.statusCode = statusCode;
    if (body !== undefined) this.body = body;
  }
}

/** Any typed error `evaluateRerankDecision` rejects with. @public */
export type RerankDecisionError =
  | DecisionRequestError
  | RerankUnsupportedQuestionError
  | RerankBackendError;

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 600_000;
const PROTOCOLS: readonly RerankProtocol[] = ["tei", "cohere"];

function optionsProblem(options: RerankDecisionOptions): string | undefined {
  if (!PROTOCOLS.includes(options.protocol)) {
    return `protocol must be "tei" or "cohere", got ${JSON.stringify(options.protocol)}`;
  }
  if (typeof options.baseUrl !== "string" || !URL.canParse(options.baseUrl)) {
    return `baseUrl must be an absolute URL, got ${JSON.stringify(options.baseUrl)}`;
  }
  const model = options.model;
  if (model !== undefined && (typeof model !== "string" || model.trim().length === 0)) {
    return "model must be a non-empty string when given";
  }
  if (options.protocol === "cohere" && model === undefined) {
    return 'protocol "cohere" needs a model: the server reads it from the request';
  }
  return timeoutProblem(options.timeoutMs);
}

function timeoutProblem(timeout: number | undefined): string | undefined {
  if (timeout === undefined) return undefined;
  if (Number.isInteger(timeout) && timeout >= 1 && timeout <= MAX_TIMEOUT_MS) return undefined;
  return `timeoutMs must be an integer from 1 to ${MAX_TIMEOUT_MS}, got ${timeout}`;
}

function booleanThresholdOf(options: RerankDecisionOptions): number {
  const threshold = options.booleanThreshold;
  if (typeof threshold !== "number" || !(threshold > 0 && threshold < 1)) {
    throw new DecisionRequestError(
      "a boolean rerank decision needs booleanThreshold, a number strictly between 0 and 1 " +
        `(reranker scores are uncalibrated and model-specific), got ${String(threshold)}`,
    );
  }
  return threshold;
}

function planOrThrow(question: RerankDecisionQuestion): RerankPlan {
  const problem = decisionRequestProblem(question);
  if (problem !== undefined) throw new DecisionRequestError(problem);
  const outcome = planRerankCall(question);
  if (outcome.ok) return outcome.plan;
  if (outcome.unsupported !== null) {
    throw new RerankUnsupportedQuestionError(outcome.unsupported, outcome.detail);
  }
  throw new DecisionRequestError(outcome.detail);
}

interface RerankCall {
  endpoint: string;
  protocol: RerankProtocol;
  body: Record<string, unknown>;
  options: RerankDecisionOptions;
}

function failureOf(call: RerankCall, timeout: AbortSignal, cause: unknown): RerankBackendError {
  const { endpoint, protocol, options } = call;
  const message = cause instanceof Error ? cause.message : String(cause);
  if (options.signal?.aborted === true) {
    return new RerankBackendError({
      reason: "cancelled",
      endpoint,
      protocol,
      detail: "cancelled by the caller",
      cause,
    });
  }
  if (timeout.aborted) {
    const ms = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const detail = `no full response within ${ms} ms`;
    return new RerankBackendError({ reason: "timeout", endpoint, protocol, detail, cause });
  }
  return new RerankBackendError({ reason: "network", endpoint, protocol, detail: message, cause });
}

/** POST the request and return the status and the full body text. */
async function postRerank(call: RerankCall): Promise<{ status: number; text: string }> {
  const { options } = call;
  const timeout = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal =
    options.signal !== undefined ? AbortSignal.any([options.signal, timeout]) : timeout;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (options.apiKey !== undefined) headers.authorization = `Bearer ${options.apiKey}`;
  try {
    const response = await boundFetch(options.fetch)(call.endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(call.body),
      signal,
    });
    return { status: response.status, text: await response.text() };
  } catch (cause) {
    throw failureOf(call, timeout, cause);
  }
}

async function fetchScores(call: RerankCall, count: number): Promise<number[]> {
  const { endpoint, protocol } = call;
  const { status, text } = await postRerank(call);
  const body = text.slice(0, MAX_ERROR_BODY_CHARS);
  if (status < 200 || status > 299) {
    const detail = `HTTP ${status}: ${body}`;
    throw new RerankBackendError({
      reason: "http_status",
      endpoint,
      protocol,
      detail,
      statusCode: status,
      body,
    });
  }
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch (cause) {
    const detail = "the body is not JSON";
    throw new RerankBackendError({
      reason: "invalid_response",
      endpoint,
      protocol,
      detail,
      statusCode: status,
      body,
      cause,
    });
  }
  const read = readRerankScores(protocol, payload, count);
  if (!read.ok) {
    throw new RerankBackendError({
      reason: "invalid_response",
      endpoint,
      protocol,
      detail: read.detail,
      statusCode: status,
      body,
    });
  }
  return read.scores;
}

/**
 * Answer one boolean or choice decision question with a reranker at `options.baseUrl`.
 *
 * ```ts
 * const route = await evaluateRerankDecision(
 *   { kind: "choice", question: "Which team owns this ticket?", context: ticket,
 *     options: { billing: "Invoices, refunds and billing details",
 *                support: "Outages, errors and bugs that stop customers" } },
 *   { protocol: "tei", baseUrl: "http://127.0.0.1:8080" },
 * );
 * route.value;  // "billing" | "support"
 * route.scores; // { billing: 0.00099, support: 0.00205 }, raw, not normalized
 * ```
 *
 * A boolean question sends its `context` as the query and its `instructions` (or the question
 * text) as the one document, and answers `true` when the score reaches `booleanThreshold`. A choice
 * sends its `context` (or the question text) as the query and one document per option.
 *
 * Rejects with {@link DecisionRequestError} for an invalid question or options,
 * {@link RerankUnsupportedQuestionError} for a score question or a choice with instructions (both
 * before any request), and {@link RerankBackendError} when the request fails.
 *
 * @public
 */
export async function evaluateRerankDecision<const Q extends RerankDecisionQuestion>(
  question: Q,
  options: RerankDecisionOptions,
): Promise<RerankDecisionResult<Q>> {
  const problem = optionsProblem(options);
  if (problem !== undefined) throw new DecisionRequestError(problem);
  const plan = planOrThrow(question);
  const threshold = question.kind === "boolean" ? booleanThresholdOf(options) : undefined;
  const call: RerankCall = {
    endpoint: `${trimTrailingSlashes(options.baseUrl)}/rerank`,
    protocol: options.protocol,
    body: rerankRequestBody(options.protocol, options.model, plan),
    options,
  };
  if (options.signal?.aborted === true) {
    const reason = options.signal.reason;
    const detail = "cancelled by the caller before the request";
    throw new RerankBackendError({
      reason: "cancelled",
      endpoint: call.endpoint,
      protocol: call.protocol,
      detail,
      cause: reason,
    });
  }
  const scores = await fetchScores(call, plan.documents.length);
  const answer = rerankAnswer(question, plan, scores, threshold);
  const result: RerankDecisionResult<Q> = {
    kind: question.kind,
    value: answer.value as DecisionValue<Q>,
    reason: answer.reason,
    model: options.model ?? null,
    protocol: options.protocol,
    scores: answer.scores,
  };
  if (threshold !== undefined) result.booleanThreshold = threshold;
  return result;
}
