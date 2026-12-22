import { LoopZeroAgentError } from "loopzero-sdk/errors";

/** The store operation that failed, carried on {@link RedisStorageError}. @public */
export type RedisStorageOperation =
  | "connect"
  | "readRecords"
  | "appendRecords"
  | "forkRecords"
  | "readOwner"
  | "writeOwner"
  | "acquire"
  | "release"
  | "upsert"
  | "query"
  | "delete"
  | "deleteIndex";

const CONNECTION_ERRORS = new Set([
  "ConnectionTimeoutError",
  "SocketClosedUnexpectedlyError",
  "ClientClosedError",
  "ClientOfflineError",
  "ReconnectStrategyError",
]);
const SOCKET_CODES = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EPIPE"]);

/**
 * True for a failure where the same call can succeed once the server is reachable again. The
 * client's error classes do not set `name` (it stays `"Error"`), so the class is read from the
 * constructor (#210).
 */
function isConnectionFailure(cause: unknown): boolean {
  if (typeof cause !== "object" || cause === null) return false;
  const { name, code } = cause as { name?: unknown; code?: unknown };
  const className = (cause as { constructor?: { name?: unknown } }).constructor?.name;
  return (
    [name, className].some((value) => typeof value === "string" && CONNECTION_ERRORS.has(value)) ||
    (typeof code === "string" && SOCKET_CODES.has(code))
  );
}

/**
 * A call to Redis or Valkey failed: the server is unreachable, refused the credentials, or answered
 * a command with an error. The client's error is the `cause`. `isRetryable` is true for a
 * connection failure, where the same call can succeed once the server is back.
 *
 * @public
 */
export class RedisStorageError extends LoopZeroAgentError {
  override readonly name = "RedisStorageError";

  constructor(
    readonly operation: RedisStorageOperation,
    cause: unknown,
    /** The agent or the vector index the failed call concerned. */
    readonly subject?: string,
  ) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    const target = subject === undefined ? "" : ` for "${subject}"`;
    super(`Redis ${operation} failed${target}: ${detail}`, {
      code: "redis_storage_failed",
      isRetryable: isConnectionFailure(cause),
      cause,
    });
  }
}
