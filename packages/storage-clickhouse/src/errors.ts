import { LoopZeroAgentError } from "loopzero-sdk/errors";

/** The store operation that failed, carried on {@link ClickHouseStorageError}. @public */
export type ClickHouseStorageOperation =
  | "migrate"
  | "readRecords"
  | "appendRecords"
  | "readOwner"
  | "writeOwner";

const SOCKET_CODES = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EPIPE"]);

function isConnectionFailure(cause: unknown): boolean {
  if (typeof cause !== "object" || cause === null) return false;
  const code = (cause as { code?: unknown }).code;
  return typeof code === "string" && SOCKET_CODES.has(code);
}

/**
 * A request to ClickHouse failed: the server is unreachable, the credentials were refused, or a
 * statement errored. The client's error is the `cause`. `isRetryable` is true for a connection
 * failure, where the same call can succeed once the server is back.
 *
 * @public
 */
export class ClickHouseStorageError extends LoopZeroAgentError {
  override readonly name = "ClickHouseStorageError";

  constructor(
    readonly operation: ClickHouseStorageOperation,
    cause: unknown,
    /** The agent the failed call concerned. */
    readonly agentId?: string,
  ) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    const target = agentId === undefined ? "" : ` for agent "${agentId}"`;
    super(`ClickHouse ${operation} failed${target}: ${detail}`, {
      code: "clickhouse_storage_failed",
      isRetryable: isConnectionFailure(cause),
      cause,
    });
  }
}
