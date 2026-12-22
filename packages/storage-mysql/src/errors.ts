import { LoopZeroAgentError } from "loopzero-sdk/errors";

/** The store operation that failed, carried on {@link MysqlStorageError}. @public */
export type MysqlStorageOperation =
  | "migrate"
  | "readRecords"
  | "appendRecords"
  | "forkRecords"
  | "readOwner"
  | "writeOwner"
  | "acquire"
  | "release"
  | "dispose";

const CONNECTION_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EPIPE",
  "PROTOCOL_CONNECTION_LOST",
  "ER_CON_COUNT_ERROR",
]);

function isConnectionFailure(cause: unknown): boolean {
  if (typeof cause !== "object" || cause === null) return false;
  const code = (cause as { code?: unknown }).code;
  return typeof code === "string" && CONNECTION_CODES.has(code);
}

/**
 * A query against MySQL failed: the server is unreachable, the credentials were refused, or a
 * statement errored. The driver's error is the `cause`. `isRetryable` is true for a connection
 * failure, where the same call can succeed once the server is back.
 *
 * @public
 */
export class MysqlStorageError extends LoopZeroAgentError {
  override readonly name = "MysqlStorageError";

  constructor(
    readonly operation: MysqlStorageOperation,
    cause: unknown,
    /** The agent the failed call concerned. */
    readonly agentId?: string,
  ) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    const target = agentId === undefined ? "" : ` for agent "${agentId}"`;
    super(`MySQL ${operation} failed${target}: ${detail}`, {
      code: "mysql_storage_failed",
      isRetryable: isConnectionFailure(cause),
      cause,
    });
  }
}
