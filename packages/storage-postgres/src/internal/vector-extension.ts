import { PostgresExtensionUnavailableError } from "../errors.js";
import { advisoryLockKey } from "./lock-key.js";
import { rollbackOrAttach } from "./migrations.js";
import type { PostgresQueryable } from "./pool.js";

/**
 * Make sure the pgvector extension exists in the database, creating it when this role may.
 *
 * Extensions are database-wide, so two stores on different schemas can race to create it; the
 * second `CREATE EXTENSION` would then fail on the catalog's unique index. A database-wide advisory
 * lock (no schema in its key) serialises them. An extension that already exists needs no privilege,
 * which is why the catalog is read first.
 */
export async function ensureVectorExtension(
  client: PostgresQueryable,
  schemaName: string,
): Promise<void> {
  const { rows } = await client.query("SELECT 1 FROM pg_extension WHERE extname = 'vector'");
  if (rows.length > 0) return;
  await client.query("BEGIN");
  try {
    await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [
      advisoryLockKey("", "migrate:extension", "vector"),
    ]);
    await client.query("CREATE EXTENSION IF NOT EXISTS vector");
    await client.query("COMMIT");
  } catch (err) {
    await rollbackOrAttach(client, err);
    throw new PostgresExtensionUnavailableError("vector", schemaName, err);
  }
}
