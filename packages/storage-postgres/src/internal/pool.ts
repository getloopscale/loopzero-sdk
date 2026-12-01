/**
 * The slice of the `pg` driver this package uses, declared structurally so a caller can pass its
 * own `pg.Pool` (or a compatible pool) without this package's public types depending on `@types/pg`.
 */

/** Anything that runs one parameterised statement. */
export interface PostgresQueryable {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

/** A connection checked out of a {@link PostgresPool}. */
export interface PostgresPoolClient extends PostgresQueryable {
  /** Return the connection. Passing an error destroys it instead of reusing it. */
  release(err?: Error | boolean): void;
  /** Listen for the connection failing while checked out. Used when present, as `pg` has it. */
  on?(event: "error", listener: (err: Error) => void): unknown;
  /** Remove a listener added with `on`. */
  off?(event: "error", listener: (err: Error) => void): unknown;
}

/**
 * A connection pool. `pg.Pool` satisfies it.
 *
 * It must hand out session-level connections: the single-writer lease is a session advisory lock
 * held on one checked-out connection, which a transaction-mode pooler (PgBouncer in `transaction`
 * mode) would silently move between clients.
 */
export interface PostgresPool extends PostgresQueryable {
  connect(): Promise<PostgresPoolClient>;
  end(): Promise<void>;
}
