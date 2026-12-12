/**
 * How a failed decision request maps onto the SDK's shared error vocabulary: the provider error
 * code in `metadata.code`, and whether the same request may succeed when sent again.
 *
 * Internal module, not part of the public API.
 */

import type { ErrorCode, ErrorMetadata } from "../../errors-base.js";
import type { SystemOneFailure, SystemOneFailureReason } from "./system-one-transport.js";

/** The shared provider error code for a failure. */
export function decisionFailureErrorCode(
  reason: SystemOneFailureReason,
  statusCode?: number,
): ErrorCode {
  if (reason === "timeout") return "timeout";
  if (reason === "network") return "network";
  if (statusCode === 401 || statusCode === 403) return "auth_failed";
  if (statusCode === 429) return "rate_limit";
  if (statusCode !== undefined && statusCode >= 500) return "server_error";
  if (statusCode !== undefined && statusCode >= 400) return "invalid_request";
  return "unknown";
}

/**
 * Whether the same request may succeed when sent again: a timeout, a network failure, or a status
 * that says "not now". `425` is Fastino's cold model ("retry after the indicated delay"), `429` a
 * rate limit, and every `5xx` includes the `529` SubQ and Nace use when overloaded.
 */
export function isRetryableDecisionFailure(
  reason: SystemOneFailureReason,
  statusCode?: number,
): boolean {
  if (reason === "timeout" || reason === "network") return true;
  if (reason !== "http_status" || statusCode === undefined) return false;
  return statusCode === 408 || statusCode === 425 || statusCode === 429 || statusCode >= 500;
}

/**
 * The options a front's error class hands `LoopZeroAgentError` for a failed request: its own
 * `code`, whether a retry may succeed, the cause, and the shared `metadata`.
 */
export function systemOneErrorOptions(
  failure: Omit<SystemOneFailure, "model" | "detail"> & { code: string; provider: string },
): { code: string; isRetryable: boolean; cause: unknown; metadata: ErrorMetadata } {
  const { code, provider, reason, endpoint, statusCode, body, cause } = failure;
  return {
    code,
    isRetryable: isRetryableDecisionFailure(reason, statusCode),
    cause,
    metadata: {
      provider,
      endpoint,
      code: decisionFailureErrorCode(reason, statusCode),
      ...(statusCode !== undefined ? { statusCode } : {}),
      ...(body !== undefined ? { raw: body } : {}),
    },
  };
}
