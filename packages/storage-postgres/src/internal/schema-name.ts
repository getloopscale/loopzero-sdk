import { ConfigurationError } from "loopzero-sdk/errors";

/** The schema used when the caller names none. */
export const DEFAULT_SCHEMA_NAME = "loopzero";

const VALID = /^[a-z_][a-z0-9_]{0,62}$/;

/**
 * Validate a PostgreSQL schema name and return it double-quoted for interpolation into DDL.
 *
 * Schema names cannot be bound as query parameters, so this is the one place a caller-supplied
 * string reaches SQL text. The accepted set is deliberately narrow (lowercase letters, digits and
 * underscores, at most 63 bytes, the server's identifier limit) and `pg_` is refused because
 * PostgreSQL reserves that prefix for system schemas.
 */
export function quoteSchemaName(schemaName: string): string {
  if (!VALID.test(schemaName) || schemaName.startsWith("pg_")) {
    throw new ConfigurationError(
      `invalid PostgreSQL schema name ${JSON.stringify(schemaName)}: use 1 to 63 lowercase ` +
        "letters, digits or underscores, starting with a letter or underscore, and not starting with pg_",
    );
  }
  return `"${schemaName}"`;
}
