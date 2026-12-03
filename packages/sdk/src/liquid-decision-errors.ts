/**
 * The typed errors of Liquid AI decisions (`evaluateLiquidDecision`, `evaluateLiquidDecisions`):
 * the request failures, the questions Liquid cannot answer, and the union a batch item carries.
 */

import { DecisionRequestError } from "./decision-evaluation.js";
import { AuthenticationError } from "./errors.js";
import type { ErrorCode } from "./errors-base.js";
import { LoopZeroAgentError } from "./errors-base.js";
import type {
  LiquidDecisionFailureReason,
  LiquidUnsupportedReason,
} from "./types/liquid-decision.js";

// Each code as a `code:` literal so tools/generate-error-codes.mjs lists it in docs/error-codes.md.
const FAILURE_CODES: Record<LiquidDecisionFailureReason, { code: string }> = {
  http_status: { code: "liquid_decision_http_error" },
  timeout: { code: "liquid_decision_timeout" },
  network: { code: "liquid_decision_network_error" },
  invalid_response: { code: "liquid_decision_invalid_response" },
  refused: { code: "liquid_decision_refused" },
  cancelled: { code: "liquid_decision_cancelled" },
};

function providerErrorCode(reason: LiquidDecisionFailureReason, statusCode?: number): ErrorCode {
  if (reason === "timeout") return "timeout";
  if (reason === "network") return "network";
  if (statusCode === 401 || statusCode === 403) return "auth_failed";
  if (statusCode === 429) return "rate_limit";
  if (statusCode !== undefined && statusCode >= 500) return "server_error";
  if (statusCode !== undefined && statusCode >= 400) return "invalid_request";
  return "unknown";
}

function isRetryableFailure(reason: LiquidDecisionFailureReason, statusCode?: number): boolean {
  if (reason === "timeout" || reason === "network") return true;
  if (reason !== "http_status" || statusCode === undefined) return false;
  return statusCode === 408 || statusCode === 429 || statusCode >= 500;
}

/** What a failed Liquid request carries into {@link LiquidDecisionError}. @public */
export interface LiquidDecisionFailure {
  reason: LiquidDecisionFailureReason;
  /** The full `/systemone` URL the request went to. */
  endpoint: string;
  /** The model the request named. */
  model: string;
  /** A one-line description of the failure. */
  detail: string;
  /** The HTTP status, when Liquid answered. */
  statusCode?: number;
  /** The start of Liquid's response body, secrets redacted, when there was one. */
  body?: string;
  /** The underlying error (a fetch rejection, a JSON parse error, the abort reason). */
  cause?: unknown;
}

/**
 * A Liquid decision request failed, or Liquid refused the question: a non-2xx status, a timeout, a
 * network failure, a body that is not the documented shape, a refusal, or the caller's
 * cancellation. Codes `liquid_decision_http_error`, `liquid_decision_timeout`,
 * `liquid_decision_network_error`, `liquid_decision_invalid_response`, `liquid_decision_refused`,
 * `liquid_decision_cancelled`.
 *
 * @public
 */
export class LiquidDecisionError extends LoopZeroAgentError {
  override readonly name: string = "LiquidDecisionError";
  readonly reason: LiquidDecisionFailureReason;
  readonly endpoint: string;
  readonly model: string;
  readonly detail: string;
  readonly statusCode?: number;
  readonly body?: string;
  constructor(failure: LiquidDecisionFailure) {
    const { reason, endpoint, model, detail, statusCode, body, cause } = failure;
    super(`liquid decision (${model}) to ${endpoint} failed (${reason}): ${detail}`, {
      code: FAILURE_CODES[reason].code,
      isRetryable: isRetryableFailure(reason, statusCode),
      cause,
      metadata: {
        provider: "liquid-ai",
        endpoint,
        code: providerErrorCode(reason, statusCode),
        ...(statusCode !== undefined ? { statusCode } : {}),
        ...(body !== undefined ? { raw: body } : {}),
      },
    });
    this.reason = reason;
    this.endpoint = endpoint;
    this.model = model;
    this.detail = detail;
    if (statusCode !== undefined) this.statusCode = statusCode;
    if (body !== undefined) this.body = body;
  }
}

/**
 * The question is valid but Liquid cannot answer it: a score question without `integer: true`.
 * Thrown before any request. Code `liquid_unsupported_question`.
 *
 * @public
 */
export class LiquidUnsupportedQuestionError extends LoopZeroAgentError {
  override readonly name: string = "LiquidUnsupportedQuestionError";
  constructor(
    readonly reason: LiquidUnsupportedReason,
    readonly detail: string,
  ) {
    super(`liquid decision cannot answer this question (${reason}): ${detail}`, {
      code: "liquid_unsupported_question",
      isRetryable: false,
    });
  }
}

/** Any typed error a Liquid decision rejects with. @public */
export type LiquidDecisionErrorKind =
  | DecisionRequestError
  | LiquidUnsupportedQuestionError
  | LiquidDecisionError
  | AuthenticationError;

/**
 * A typed decision error becomes an item's outcome; anything else is a defect and propagates.
 *
 * @internal
 */
export function typedOrRethrow(error: unknown): LiquidDecisionErrorKind {
  if (
    error instanceof DecisionRequestError ||
    error instanceof LiquidUnsupportedQuestionError ||
    error instanceof LiquidDecisionError ||
    error instanceof AuthenticationError
  ) {
    return error;
  }
  throw error;
}
