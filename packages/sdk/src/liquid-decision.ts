/**
 * Liquid AI's decision models (`d1.2`, `d1.2-ultra`) as a backend for the SDK's decision
 * questions: `evaluateLiquidDecision` answers one, `evaluateLiquidDecisions` answers many, asking
 * every question that shares a context in one request to `POST <baseUrl>/systemone`.
 *
 * Liquid's models are not chat models, which is why this is not a provider profile: a profile routes
 * `provider/model` to a chat transport, and this endpoint takes no messages and generates no text.
 * It sits beside `evaluateDecision` (a chat model) and `evaluateRerankDecision` (a reranker): the
 * same `DecisionQuestion` in, a result with the same `kind`, `value`, `reason` and `model` out, and
 * the same `DecisionRequestError` for an invalid question. Liquid returns calibrated probabilities
 * with no generated tokens, so there is no retry and no answer to repair.
 *
 * Contract: https://docs.liquid.ai/lfm/models/d1.md, read 2026-12-03.
 */

import { DecisionRequestError } from "./decision-evaluation.js";
import { AuthenticationError } from "./errors.js";
import { decisionRequestProblem } from "./internal/decision/decision-contract.js";
import {
  decodeLiquidResponse,
  encodeLiquidBody,
  type LiquidQuestionPlan,
  type LiquidRead,
  liquidAnswer,
  liquidMediaProblem,
  MAX_LIQUID_BODY_BYTES,
  MAX_LIQUID_QUESTIONS_PER_CALL,
  planLiquidQuestion,
} from "./internal/decision/liquid-codec.js";
import { boundFetch } from "./internal/runtime-fetch.js";
import { redactSecrets } from "./internal/security/index.js";
import { trimTrailingSlashes } from "./internal/trim-trailing-slashes.js";
import {
  LiquidDecisionError,
  type LiquidDecisionErrorKind,
  type LiquidDecisionFailure,
  LiquidUnsupportedQuestionError,
  typedOrRethrow,
} from "./liquid-decision-errors.js";
import type { DecisionQuestion, DecisionValue } from "./types/decision.js";
import type {
  LiquidDecisionFailureReason,
  LiquidDecisionOptions,
  LiquidDecisionResult,
  LiquidDecisionsOptions,
} from "./types/liquid-decision.js";

const DEFAULT_BASE_URL = "https://api.liquid.ai/decisions/v1";
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 600_000;
const DEFAULT_BOOLEAN_THRESHOLD = 0.5;
const DEFAULT_CONCURRENCY = 4;
const MAX_CONCURRENCY = 32;
const MAX_ERROR_BODY_CHARS = 2048;
/** `LIQUID_API_KEY` is the name Liquid's docs use; `LIQUIDAI_API_KEY` is OpenClaw's. */
const API_KEY_VARIABLES = ["LIQUID_API_KEY", "LIQUIDAI_API_KEY"] as const;

/**
 * The outcome of one item of `evaluateLiquidDecisions`, at the item's position in the input. A
 * failed item carries the same typed error `evaluateLiquidDecision` would have thrown for it.
 *
 * @public
 */
export type LiquidDecisionBatchOutcome<Q extends DecisionQuestion = DecisionQuestion> =
  | { index: number; ok: true; result: LiquidDecisionResult<Q> }
  | { index: number; ok: false; error: LiquidDecisionErrorKind };

function targetProblem(options: LiquidDecisionOptions): string | undefined {
  if (typeof options !== "object" || options === null) return "options are required";
  if (typeof options.model !== "string" || options.model.trim().length === 0) {
    return 'model is required, e.g. "d1.2" or "d1.2-ultra"';
  }
  const { baseUrl } = options;
  if (baseUrl !== undefined && (typeof baseUrl !== "string" || !URL.canParse(baseUrl))) {
    return `baseUrl must be an absolute URL, got ${JSON.stringify(baseUrl)}`;
  }
  return undefined;
}

function optionsProblem(options: LiquidDecisionOptions): string | undefined {
  const target = targetProblem(options);
  if (target !== undefined) return target;
  const { timeoutMs, booleanThreshold } = options;
  if (
    timeoutMs !== undefined &&
    !(Number.isInteger(timeoutMs) && timeoutMs >= 1 && timeoutMs <= MAX_TIMEOUT_MS)
  ) {
    return `timeoutMs must be an integer from 1 to ${MAX_TIMEOUT_MS}, got ${timeoutMs}`;
  }
  if (
    booleanThreshold !== undefined &&
    !(typeof booleanThreshold === "number" && booleanThreshold > 0 && booleanThreshold < 1)
  ) {
    return `booleanThreshold must be a number strictly between 0 and 1, got ${String(booleanThreshold)}`;
  }
  return liquidMediaProblem(options.images, options.audio);
}

function resolveApiKey(options: LiquidDecisionOptions): string {
  const key =
    options.apiKey ??
    API_KEY_VARIABLES.map((name) => process.env[name]).find((value) => value !== undefined);
  if (key === undefined || key.trim().length === 0) {
    throw new AuthenticationError(
      "liquid decision needs an API key: pass apiKey, or set LIQUID_API_KEY (or LIQUIDAI_API_KEY)",
      { code: "liquid_missing_api_key" },
    );
  }
  return key;
}

/** Validate options and resolve what every request of one evaluation shares. */
function prepare(options: LiquidDecisionOptions): Connection {
  const problem = optionsProblem(options);
  if (problem !== undefined) throw new DecisionRequestError(problem);
  return {
    endpoint: `${trimTrailingSlashes(options.baseUrl ?? DEFAULT_BASE_URL)}/systemone`,
    model: options.model,
    apiKey: resolveApiKey(options),
    options,
  };
}

function planOrThrow(question: DecisionQuestion): LiquidQuestionPlan {
  const problem = decisionRequestProblem(question);
  if (problem !== undefined) throw new DecisionRequestError(problem);
  const outcome = planLiquidQuestion(question);
  if (!outcome.ok) throw new LiquidUnsupportedQuestionError(outcome.unsupported, outcome.detail);
  return outcome.plan;
}

interface Connection {
  endpoint: string;
  model: string;
  apiKey: string;
  options: LiquidDecisionOptions;
}

/** Liquid's text with the call's own key masked first, then every other recognised secret. */
function safeBody(connection: Connection, text: string): string {
  const masked = text.split(connection.apiKey).join("[redacted]");
  return redactSecrets(masked).slice(0, MAX_ERROR_BODY_CHARS);
}

function failure(
  connection: Connection,
  reason: LiquidDecisionFailureReason,
  detail: string,
  extra: Pick<LiquidDecisionFailure, "statusCode" | "body" | "cause"> = {},
): LiquidDecisionError {
  const { endpoint, model } = connection;
  return new LiquidDecisionError({ reason, endpoint, model, detail, ...extra });
}

function transportFailure(
  connection: Connection,
  timeout: AbortSignal,
  cause: unknown,
): LiquidDecisionError {
  if (connection.options.signal?.aborted === true) {
    return failure(connection, "cancelled", "cancelled by the caller", { cause });
  }
  if (timeout.aborted) {
    const ms = connection.options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    return failure(connection, "timeout", `no full response within ${ms} ms`, { cause });
  }
  const detail = cause instanceof Error ? cause.message : String(cause);
  return failure(connection, "network", detail, { cause });
}

async function post(
  connection: Connection,
  body: string,
): Promise<{ status: number; text: string }> {
  const { options } = connection;
  if (options.signal?.aborted === true) {
    const cause = options.signal.reason;
    throw failure(connection, "cancelled", "cancelled by the caller before the request", { cause });
  }
  const timeout = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal =
    options.signal !== undefined ? AbortSignal.any([options.signal, timeout]) : timeout;
  try {
    const response = await boundFetch(options.fetch)(connection.endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${connection.apiKey}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body,
      signal,
    });
    return { status: response.status, text: await response.text() };
  } catch (cause) {
    throw transportFailure(connection, timeout, cause);
  }
}

/** One `/systemone` request for plans that share a state; one read per plan, in order. */
async function ask(
  connection: Connection,
  plans: readonly LiquidQuestionPlan[],
  body: string,
): Promise<{ model: string; usage: LiquidDecisionResult["usage"]; answers: LiquidRead[] }> {
  const { status, text } = await post(connection, body);
  if (status < 200 || status > 299) {
    const safe = safeBody(connection, text);
    throw failure(connection, "http_status", `HTTP ${status}: ${safe}`, {
      statusCode: status,
      body: safe,
    });
  }
  // A body that echoes the credential is refused whole: nothing from it may reach a log.
  if (text.includes(connection.apiKey)) {
    const detail = "the response repeats the API key, so it was discarded";
    throw failure(connection, "invalid_response", detail, { statusCode: status });
  }
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch (cause) {
    const body = safeBody(connection, text);
    throw failure(connection, "invalid_response", "the body is not JSON", {
      statusCode: status,
      body,
      cause,
    });
  }
  const decoded = decodeLiquidResponse(plans, payload);
  if (!decoded.ok) {
    const body = safeBody(connection, text);
    throw failure(connection, "invalid_response", decoded.detail, { statusCode: status, body });
  }
  return decoded.value;
}

function resultOf<Q extends DecisionQuestion>(
  connection: Connection,
  plan: LiquidQuestionPlan,
  read: LiquidRead,
  response: { model: string; usage: LiquidDecisionResult["usage"] },
): LiquidDecisionResult<Q> {
  if (read.kind === "refused") {
    throw failure(connection, "refused", "Liquid answered this question with a refusal");
  }
  const threshold = connection.options.booleanThreshold ?? DEFAULT_BOOLEAN_THRESHOLD;
  const answer = liquidAnswer(plan.question, read, threshold);
  const result: LiquidDecisionResult<Q> = {
    kind: plan.question.kind as Q["kind"],
    value: answer.value as DecisionValue<Q>,
    reason: answer.reason,
    model: response.model,
    estimate: answer.estimate,
    usage: { ...response.usage },
  };
  if (plan.question.kind === "boolean") result.booleanThreshold = threshold;
  return result;
}

function bodyFor(connection: Connection, plans: readonly LiquidQuestionPlan[]): string {
  const { options, model } = connection;
  return encodeLiquidBody({
    model,
    state: (plans[0] as LiquidQuestionPlan).state,
    plans,
    images: options.images,
    audio: options.audio,
  });
}

function oversized(body: string): string | undefined {
  const bytes = Buffer.byteLength(body);
  return bytes < MAX_LIQUID_BODY_BYTES
    ? undefined
    : `the request body is ${bytes} bytes; Liquid accepts under ${MAX_LIQUID_BODY_BYTES}, base64 media included`;
}

/**
 * Answer one decision question with Liquid AI's decision model `options.model`.
 *
 * ```ts
 * const route = await evaluateLiquidDecision(
 *   { kind: "choice", question: "Which team should handle this ticket?", context: ticket,
 *     options: { billing: "Charges, invoices and refunds", engineering: "Bugs and crashes" } },
 *   { model: "d1.2" },
 * );
 * route.value;                 // "billing" | "engineering"
 * route.estimate.probabilities; // Liquid's distribution over both options
 * ```
 *
 * The question text is sent as Liquid's `instructions` (its `instructions` follow after a blank
 * line) and the `context` as Liquid's `state`. A boolean answers `true` when Liquid's probability of
 * yes reaches `booleanThreshold` (default 0.5). A score needs `integer: true`: its levels are the
 * whole numbers from `min` to `max`, and the value is Liquid's weighted position, rounded.
 *
 * Rejects with {@link DecisionRequestError} for an invalid question or options, or a body over
 * Liquid's 4.5 MB limit, {@link LiquidUnsupportedQuestionError} for a score without `integer: true`
 * (all before any request), `AuthenticationError` (`liquid_missing_api_key`) when no key is set,
 * and {@link LiquidDecisionError} when the request fails, the answer is not the documented shape,
 * or Liquid refuses the question.
 *
 * @public
 */
export async function evaluateLiquidDecision<const Q extends DecisionQuestion>(
  question: Q,
  options: LiquidDecisionOptions,
): Promise<LiquidDecisionResult<Q>> {
  const connection = prepare(options);
  const plan = planOrThrow(question);
  const body = bodyFor(connection, [plan]);
  const tooLarge = oversized(body);
  if (tooLarge !== undefined) throw new DecisionRequestError(tooLarge);
  const response = await ask(connection, [plan], body);
  return resultOf<Q>(connection, plan, response.answers[0] as LiquidRead, response);
}

interface PlannedItem {
  index: number;
  plan: LiquidQuestionPlan;
}

function fitsOneRequest(connection: Connection, items: readonly PlannedItem[]): boolean {
  if (items.length > MAX_LIQUID_QUESTIONS_PER_CALL) return false;
  const body = bodyFor(
    connection,
    items.map((item) => item.plan),
  );
  return oversized(body) === undefined;
}

function groupByState(items: readonly PlannedItem[]): PlannedItem[][] {
  const groups = new Map<string, PlannedItem[]>();
  for (const item of items) {
    const key = JSON.stringify(item.plan.state);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [item]);
    else group.push(item);
  }
  return [...groups.values()];
}

/**
 * Group items by state, then pack each group into requests of at most 128 questions whose body
 * stays under Liquid's limit. An item too large to fit even alone is returned in `alone`.
 */
function packRequests(
  connection: Connection,
  items: readonly PlannedItem[],
): { requests: PlannedItem[][]; alone: PlannedItem[] } {
  const packed = { requests: [] as PlannedItem[][], alone: [] as PlannedItem[] };
  for (const group of groupByState(items)) packGroup(connection, group, packed);
  return packed;
}

/** Greedily fill requests from one state's items, in input order. */
function packGroup(
  connection: Connection,
  group: readonly PlannedItem[],
  packed: { requests: PlannedItem[][]; alone: PlannedItem[] },
): void {
  let current: PlannedItem[] = [];
  for (const item of group) {
    if (fitsOneRequest(connection, [...current, item])) {
      current.push(item);
      continue;
    }
    if (current.length > 0) packed.requests.push(current);
    current = fitsOneRequest(connection, [item]) ? [item] : [];
    if (current.length === 0) packed.alone.push(item);
  }
  if (current.length > 0) packed.requests.push(current);
}

/** Ask one packed request and write an outcome for every question it carried. */
async function settleRequest<Q extends DecisionQuestion>(
  connection: Connection,
  items: readonly PlannedItem[],
  outcomes: LiquidDecisionBatchOutcome<Q>[],
): Promise<void> {
  const plans = items.map((item) => item.plan);
  let response: Awaited<ReturnType<typeof ask>>;
  try {
    response = await ask(connection, plans, bodyFor(connection, plans));
  } catch (error) {
    const typed = typedOrRethrow(error);
    for (const { index } of items) outcomes[index] = { index, ok: false, error: typed };
    return;
  }
  for (const [offset, { index, plan }] of items.entries()) {
    try {
      const read = response.answers[offset] as LiquidRead;
      outcomes[index] = { index, ok: true, result: resultOf<Q>(connection, plan, read, response) };
    } catch (error) {
      outcomes[index] = { index, ok: false, error: typedOrRethrow(error) };
    }
  }
}

/**
 * Answer many decision questions with Liquid AI's decision model `options.model`, and get one
 * outcome per question, in input order. Questions with the same `context` are asked together, up
 * to 128 in one request, so Liquid bills that context once; at most `concurrency` requests run at a
 * time. A question that fails does not fail the batch: its outcome carries the typed error
 * {@link evaluateLiquidDecision} would have thrown for it, and a failed request fails every
 * question it carried.
 *
 * Throws {@link DecisionRequestError} for invalid options or `concurrency`, and
 * `AuthenticationError` (`liquid_missing_api_key`) when no key is set, both before any request.
 *
 * @public
 */
export async function evaluateLiquidDecisions<const Q extends DecisionQuestion>(
  questions: readonly Q[],
  options: LiquidDecisionsOptions,
): Promise<LiquidDecisionBatchOutcome<Q>[]> {
  const { concurrency = DEFAULT_CONCURRENCY, ...single } = options;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > MAX_CONCURRENCY) {
    throw new DecisionRequestError(
      `concurrency must be an integer from 1 to ${MAX_CONCURRENCY}, got ${concurrency}`,
    );
  }
  const connection = prepare(single);
  const outcomes: LiquidDecisionBatchOutcome<Q>[] = new Array(questions.length);
  const planned: PlannedItem[] = [];
  for (const [index, question] of questions.entries()) {
    try {
      planned.push({ index, plan: planOrThrow(question) });
    } catch (error) {
      outcomes[index] = { index, ok: false, error: typedOrRethrow(error) };
    }
  }
  const { requests, alone } = packRequests(connection, planned);
  for (const { index, plan } of alone) {
    const body = bodyFor(connection, [plan]);
    const error = new DecisionRequestError(oversized(body) as string);
    outcomes[index] = { index, ok: false, error };
  }
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let position = next++; position < requests.length; position = next++) {
      await settleRequest(connection, requests[position] as PlannedItem[], outcomes);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, requests.length) }, worker));
  return outcomes;
}
