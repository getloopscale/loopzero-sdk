/**
 * The typed errors of native decisions (`evaluateNativeDecision`, `evaluateNativeDecisions`): the
 * request failures, the questions a provider cannot answer, and the union a batch item carries.
 */

import { DecisionRequestError } from "./decision-evaluation.js";
import { AuthenticationError } from "./errors.js";
import { LoopZeroAgentError } from "./errors-base.js";
import { systemOneErrorOptions } from "./internal/decision/system-one-failure-codes.js";
import type {
  NativeDecisionFailureReason,
  NativeDecisionProvider,
  NativeUnsupportedReason,
} from "./types/native-decision.js";

// Each code as a `code:` literal so tools/generate-error-codes.mjs lists it in docs/error-codes.md.
const FAILURE_CODES: Record<NativeDecisionFailureReason, { code: string }> = {
  http_status: { code: "native_decision_http_error" },
  timeout: { code: "native_decision_timeout" },
  network: { code: "native_decision_network_error" },
  invalid_response: { code: "native_decision_invalid_response" },
  refused: { code: "native_decision_refused" },
  cancelled: { code: "native_decision_cancelled" },
};

/** What a failed native decision request carries into {@link NativeDecisionError}. @public */
export interface NativeDecisionFailure {
  provider: NativeDecisionProvider;
  reason: NativeDecisionFailureReason;
  /** The full `/systemone` URL the request went to. */
  endpoint: string;
  /** The model the request named. */
  model: string;
  /** A one-line description of the failure. */
  detail: string;
  /** The HTTP status, when the provider answered. */
  statusCode?: number;
  /** The start of the provider's response body, secrets redacted, when there was one. */
  body?: string;
  /** The underlying error (a fetch rejection, a JSON parse error, the abort reason). */
  cause?: unknown;
}

/**
 * A native decision request failed, or the provider refused the question: a non-2xx status, a
 * timeout, a network failure, a body that is not the documented shape, a refusal, or the caller's
 * cancellation. Codes `native_decision_http_error`, `native_decision_timeout`,
 * `native_decision_network_error`, `native_decision_invalid_response`, `native_decision_refused`,
 * `native_decision_cancelled`; `provider` and `metadata.provider` name the provider.
 *
 * @public
 */
export class NativeDecisionError extends LoopZeroAgentError {
  override readonly name: string = "NativeDecisionError";
  readonly provider: NativeDecisionProvider;
  readonly reason: NativeDecisionFailureReason;
  readonly endpoint: string;
  readonly model: string;
  readonly detail: string;
  readonly statusCode?: number;
  readonly body?: string;
  constructor(failure: NativeDecisionFailure) {
    const { provider, reason, endpoint, model, detail, statusCode, body } = failure;
    super(
      `${provider} decision (${model}) to ${endpoint} failed (${reason}): ${detail}`,
      systemOneErrorOptions({ ...failure, code: FAILURE_CODES[reason].code }),
    );
    this.provider = provider;
    this.reason = reason;
    this.endpoint = endpoint;
    this.model = model;
    this.detail = detail;
    if (statusCode !== undefined) this.statusCode = statusCode;
    if (body !== undefined) this.body = body;
  }
}

/**
 * The question is valid but the chosen provider cannot answer it: a score without `integer: true`,
 * or more options or levels than the provider accepts. Thrown before any request. Code
 * `native_decision_unsupported_question`.
 *
 * @public
 */
export class NativeUnsupportedQuestionError extends LoopZeroAgentError {
  override readonly name: string = "NativeUnsupportedQuestionError";
  constructor(
    readonly provider: NativeDecisionProvider,
    readonly reason: NativeUnsupportedReason,
    readonly detail: string,
  ) {
    super(`${provider} decision cannot answer this question (${reason}): ${detail}`, {
      code: "native_decision_unsupported_question",
      isRetryable: false,
    });
  }
}

/** Any typed error a native decision rejects with. @public */
export type NativeDecisionErrorKind =
  | DecisionRequestError
  | NativeUnsupportedQuestionError
  | NativeDecisionError
  | AuthenticationError;

/**
 * A typed decision error becomes an item's outcome; anything else is a defect and propagates.
 *
 * @internal
 */
export function nativeTypedOrRethrow(error: unknown): NativeDecisionErrorKind {
  if (
    error instanceof DecisionRequestError ||
    error instanceof NativeUnsupportedQuestionError ||
    error instanceof NativeDecisionError ||
    error instanceof AuthenticationError
  ) {
    return error;
  }
  throw error;
}
