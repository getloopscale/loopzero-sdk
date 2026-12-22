import { LoopZeroAgentError } from "loopzero-sdk/errors";

/** The store operation that failed, carried on {@link DynamoStorageError}. @public */
export type DynamoStorageOperation =
  | "createTable"
  | "readRecords"
  | "appendRecords"
  | "forkRecords"
  | "readOwner"
  | "writeOwner"
  | "acquire"
  | "release";

const RETRYABLE = new Set([
  "ProvisionedThroughputExceededException",
  "ThrottlingException",
  "RequestLimitExceeded",
  "InternalServerError",
  "ServiceUnavailable",
  "TimeoutError",
]);
const SOCKET_CODES = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EPIPE"]);

function isRetryableFailure(cause: unknown): boolean {
  if (typeof cause !== "object" || cause === null) return false;
  const { name, code } = cause as { name?: unknown; code?: unknown };
  return (
    (typeof name === "string" && RETRYABLE.has(name)) ||
    (typeof code === "string" && SOCKET_CODES.has(code))
  );
}

/**
 * A call to DynamoDB failed: the endpoint is unreachable, the credentials were refused, the table
 * is missing, or a request errored. The client's error is the `cause`. `isRetryable` is true for
 * throttling and connection failures, where the same call can succeed later.
 *
 * @public
 */
export class DynamoStorageError extends LoopZeroAgentError {
  override readonly name = "DynamoStorageError";

  constructor(
    readonly operation: DynamoStorageOperation,
    readonly tableName: string,
    cause: unknown,
    /** The agent the failed call concerned. */
    readonly agentId?: string,
  ) {
    const detail = cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);
    const target = agentId === undefined ? "" : ` for agent "${agentId}"`;
    super(`DynamoDB ${operation} failed on table "${tableName}"${target}: ${detail}`, {
      code: "dynamodb_storage_failed",
      isRetryable: isRetryableFailure(cause),
      cause,
    });
  }
}

/** True when DynamoDB refused a write because its condition did not hold. */
export function isConditionFailed(error: unknown): boolean {
  return error instanceof Error && error.name === "ConditionalCheckFailedException";
}
