/**
 * The I/O half of a System One decision: one `POST <base>/systemone` with a timeout and the
 * caller's cancellation, the status and body checks, and the failures, built by the caller's own
 * error class so each provider front keeps its public error type.
 *
 * Every body text kept on a failure has the call's credential masked first and every other
 * recognised secret redacted after, and a 2xx body that repeats the credential is discarded whole,
 * so nothing from it can reach a log.
 *
 * Internal module, not part of the public API.
 */

import { boundFetch } from "../runtime-fetch.js";
import { redactSecrets } from "../security/index.js";
import {
  decodeSystemOneResponse,
  type SystemOneDialect,
  type SystemOneQuestionPlan,
  type SystemOneResponse,
  systemOneQuestions,
} from "./system-one-codec.js";

const MAX_ERROR_BODY_CHARS = 2048;

/** Why a System One request failed. */
export type SystemOneFailureReason =
  | "http_status"
  | "timeout"
  | "network"
  | "invalid_response"
  | "refused"
  | "cancelled";

/** What a failed request carries into the provider front's error. */
export interface SystemOneFailure {
  reason: SystemOneFailureReason;
  endpoint: string;
  model: string;
  detail: string;
  statusCode?: number;
  body?: string;
  cause?: unknown;
}

/** Everything one evaluation's requests share. */
export interface SystemOneCall {
  dialect: SystemOneDialect;
  /** The full `/systemone` URL. */
  endpoint: string;
  model: string;
  /** Request headers, the credential's included. */
  headers: Record<string, string>;
  /** The credential, masked out of every body text kept. */
  secret: string;
  /** The JSON body for one state and its `questions` object. */
  encodeBody: (
    state: SystemOneQuestionPlan["state"],
    questions: Record<string, Record<string, unknown>>,
  ) => Record<string, unknown>;
  timeoutMs: number;
  signal?: AbortSignal;
  fetch?: typeof fetch;
  booleanThreshold: number;
  /**
   * Turns a provider's 2xx body into a System One body before it is read, for a provider whose
   * answers come in another shape (`decision-wires.ts`). `names` are the wire question names asked.
   */
  decodePayload?: (payload: unknown, names: readonly string[]) => unknown;
  /** Builds the front's typed error for a failure. */
  fail: (failure: SystemOneFailure) => Error;
}

/** What one decision POST needs: the System One call, less what only System One reads. */
export type DecisionHttpCall = Pick<
  SystemOneCall,
  "endpoint" | "model" | "headers" | "secret" | "timeoutMs" | "signal" | "fetch" | "fail"
>;

/** The request body for plans that share one state. */
export function systemOneBody(
  call: SystemOneCall,
  plans: readonly SystemOneQuestionPlan[],
): string {
  const state = (plans[0] as SystemOneQuestionPlan).state;
  return JSON.stringify(call.encodeBody(state, systemOneQuestions(plans)));
}

/** Why `body` is over the provider's documented size, or `undefined` when it fits. */
export function oversizedProblem(call: SystemOneCall, body: string): string | undefined {
  const limit = call.dialect.bodyLimit;
  if (limit === undefined) return undefined;
  const bytes = Buffer.byteLength(body);
  const fits = limit.inclusive ? bytes <= limit.bytes : bytes < limit.bytes;
  if (fits) return undefined;
  const accepts = limit.inclusive ? `at most ${limit.bytes}` : `under ${limit.bytes}`;
  return `the request body is ${bytes} bytes; ${call.dialect.displayName} accepts ${accepts}, base64 media included`;
}

/** The provider's text with the call's own key masked first, then every other recognised secret. */
export function safeBody(call: DecisionHttpCall, text: string): string {
  const masked = text.split(call.secret).join("[redacted]");
  return redactSecrets(masked).slice(0, MAX_ERROR_BODY_CHARS);
}

/** The front's error for a failure of this call. */
export function systemOneFailure(
  call: DecisionHttpCall,
  failure: Omit<SystemOneFailure, "endpoint" | "model">,
): Error {
  return call.fail({ ...failure, endpoint: call.endpoint, model: call.model });
}

function transportFailure(call: DecisionHttpCall, timeout: AbortSignal, cause: unknown): Error {
  if (call.signal?.aborted === true) {
    return systemOneFailure(call, {
      reason: "cancelled",
      detail: "cancelled by the caller",
      cause,
    });
  }
  if (timeout.aborted) {
    const detail = `no full response within ${call.timeoutMs} ms`;
    return systemOneFailure(call, { reason: "timeout", detail, cause });
  }
  const detail = cause instanceof Error ? cause.message : String(cause);
  return systemOneFailure(call, { reason: "network", detail, cause });
}

async function post(
  call: DecisionHttpCall,
  body: string,
): Promise<{ status: number; text: string }> {
  if (call.signal?.aborted === true) {
    const detail = "cancelled by the caller before the request";
    throw systemOneFailure(call, { reason: "cancelled", detail, cause: call.signal.reason });
  }
  const timeout = AbortSignal.timeout(call.timeoutMs);
  const signal = call.signal !== undefined ? AbortSignal.any([call.signal, timeout]) : timeout;
  try {
    const response = await boundFetch(call.fetch)(call.endpoint, {
      method: "POST",
      headers: { ...call.headers, "content-type": "application/json", accept: "application/json" },
      body,
      signal,
    });
    return { status: response.status, text: await response.text() };
  } catch (cause) {
    throw transportFailure(call, timeout, cause);
  }
}

function parseJson(call: DecisionHttpCall, status: number, text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (cause) {
    const body = safeBody(call, text);
    const detail = "the body is not JSON";
    throw systemOneFailure(call, {
      reason: "invalid_response",
      detail,
      statusCode: status,
      body,
      cause,
    });
  }
}

/**
 * One decision POST: the parsed 2xx body with its status and text, or the call's typed failure for
 * a non-2xx status, a body that repeats the credential, or a body that is not JSON.
 */
export async function postDecision(
  call: DecisionHttpCall,
  body: string,
): Promise<{ status: number; text: string; json: unknown }> {
  const { status, text } = await post(call, body);
  if (status < 200 || status > 299) {
    const safe = safeBody(call, text);
    const detail = `HTTP ${status}: ${safe}`;
    throw systemOneFailure(call, { reason: "http_status", detail, statusCode: status, body: safe });
  }
  // A body that echoes the credential is refused whole: nothing from it may reach a log.
  if (text.includes(call.secret)) {
    const detail = "the response repeats the API key, so it was discarded";
    throw systemOneFailure(call, { reason: "invalid_response", detail, statusCode: status });
  }
  return { status, text, json: parseJson(call, status, text) };
}

/** One `/systemone` request for plans that share a state; one read per plan, in order. */
export async function askSystemOne(
  call: SystemOneCall,
  plans: readonly SystemOneQuestionPlan[],
  body: string,
): Promise<SystemOneResponse> {
  const { status, text, json } = await postDecision(call, body);
  const names = plans.map((_, index) => `q${index}`);
  const payload = call.decodePayload === undefined ? json : call.decodePayload(json, names);
  const decoded = decodeSystemOneResponse(plans, payload, call.dialect);
  if (!decoded.ok) {
    const body = safeBody(call, text);
    const failure = {
      reason: "invalid_response" as const,
      detail: decoded.detail,
      statusCode: status,
    };
    throw systemOneFailure(call, { ...failure, body });
  }
  return decoded.value;
}
