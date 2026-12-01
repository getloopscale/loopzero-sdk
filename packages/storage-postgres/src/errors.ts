import { LoopZeroAgentError } from "loopzero-sdk/errors";

/**
 * The database holds a schema written by a newer release of this package.
 *
 * Opening refuses rather than reading or writing: a newer schema may store records in a shape this
 * release does not know, and writing next to them would mix two formats in one table. The fix is
 * to run a release that supports `foundVersion`, or to restore a backup taken before the upgrade.
 * Never edit the `schema_migrations` table to get past this.
 *
 * @public
 */
export class PostgresSchemaTooNewError extends LoopZeroAgentError {
  override readonly name = "PostgresSchemaTooNewError";

  constructor(
    readonly schemaName: string,
    readonly foundVersion: number,
    readonly supportedVersion: number,
  ) {
    super(
      `PostgreSQL schema "${schemaName}" is at version ${foundVersion}, but this release of ` +
        `loopzero-storage-postgres supports up to version ${supportedVersion}. Run a release ` +
        "that supports it, or restore a backup taken before the upgrade.",
      { code: "postgres_schema_too_new", isRetryable: false },
    );
  }
}

/**
 * A migration recorded in the database does not match the one this release ships under the same
 * version number, so the schema was changed by something other than this package.
 *
 * @public
 */
export class PostgresSchemaDriftError extends LoopZeroAgentError {
  override readonly name = "PostgresSchemaDriftError";

  constructor(
    readonly schemaName: string,
    readonly version: number,
    readonly recordedName: string,
    readonly expectedName: string,
  ) {
    super(
      `PostgreSQL schema "${schemaName}" records migration ${version} as "${recordedName}", ` +
        `but this release ships "${expectedName}" under that version. The schema was changed ` +
        "outside loopzero-storage-postgres; restore it from a backup.",
      { code: "postgres_schema_drift", isRetryable: false },
    );
  }
}

/** The store operation that failed, carried on {@link PostgresStorageError}. */
export type PostgresStorageOperation =
  | "migrate"
  | "readRecords"
  | "appendRecords"
  | "acquire"
  | "release"
  | "dispose";

/**
 * A query against PostgreSQL failed: the server is unreachable, the credentials were refused, or
 * a statement errored. The driver's error is the `cause`.
 *
 * `isRetryable` is true when the failure is a connection-level one (SQLSTATE class 08, or a socket
 * error such as `ECONNREFUSED`), where the same call can succeed once the server is back.
 *
 * @public
 */
export class PostgresStorageError extends LoopZeroAgentError {
  override readonly name = "PostgresStorageError";

  constructor(
    readonly operation: PostgresStorageOperation,
    readonly schemaName: string,
    cause: unknown,
    readonly agentId?: string,
  ) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    const target = agentId === undefined ? "" : ` for agent "${agentId}"`;
    super(`PostgreSQL ${operation} failed on schema "${schemaName}"${target}: ${detail}`, {
      code: "postgres_storage_failed",
      isRetryable: isConnectionFailure(cause),
      cause,
    });
  }
}

const SOCKET_ERRORS = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EPIPE"]);

function isConnectionFailure(cause: unknown): boolean {
  if (typeof cause !== "object" || cause === null) return false;
  const code = (cause as { code?: unknown }).code;
  if (typeof code !== "string") return false;
  return code.startsWith("08") || SOCKET_ERRORS.has(code);
}
