import { LoopZeroAgentError } from "loopzero-sdk/errors";

/** The store operation that failed, carried on {@link MongoStorageError}. @public */
export type MongoStorageOperation =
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
  "MongoNetworkError",
  "MongoNetworkTimeoutError",
  "MongoServerSelectionError",
  "MongoTopologyClosedError",
  "MongoNotConnectedError",
]);

function isConnectionFailure(cause: unknown): boolean {
  return cause instanceof Error && CONNECTION_ERRORS.has(cause.name);
}

/**
 * A call to MongoDB failed: no server could be selected, the credentials were refused, or a command
 * errored. The driver's error is the `cause`. `isRetryable` is true for a network or server
 * selection failure, where the same call can succeed once the server is back.
 *
 * @public
 */
export class MongoStorageError extends LoopZeroAgentError {
  override readonly name = "MongoStorageError";

  constructor(
    readonly operation: MongoStorageOperation,
    cause: unknown,
    /** The agent or the vector index the failed call concerned. */
    readonly subject?: string,
  ) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    const target = subject === undefined ? "" : ` for "${subject}"`;
    super(`MongoDB ${operation} failed${target}: ${detail}`, {
      code: "mongodb_storage_failed",
      isRetryable: isConnectionFailure(cause),
      cause,
    });
  }
}

/** True for a duplicate key error (code 11000), the answer to an insert that lost a race. */
export function isDuplicateKey(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && (error as { code?: unknown }).code === 11000
  );
}
