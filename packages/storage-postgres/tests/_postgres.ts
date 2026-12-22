/**
 * Shared setup for the tests that need a real PostgreSQL. They run when
 * `LOOPZERO_PG_CONTRACT_URL` names a server (any PostgreSQL 16 or newer; CI uses a
 * `pgvector/pgvector:pg17` service container) and skip otherwise.
 *
 * Every test file works in schemas it creates under a random name and drops them afterwards, so
 * the suites can share one database and run in parallel.
 */
import { randomBytes } from "node:crypto";

import pg from "pg";

export const PG_URL = (process.env.LOOPZERO_PG_CONTRACT_URL ?? "").trim();
if (PG_URL === "" && process.env.LOOPZERO_CONTRACT_REQUIRED === "1") {
  throw new Error("LOOPZERO_CONTRACT_REQUIRED=1 but LOOPZERO_PG_CONTRACT_URL is not set");
}
export const NO_PG = PG_URL === "";

/** A connection string that reaches no server: port 1 on loopback refuses at once. */
export const UNREACHABLE_URL = "postgres://nobody:nothing@127.0.0.1:1/none";

const created: string[] = [];

/** A fresh schema name, recorded for {@link dropCreatedSchemas}. */
export function freshSchemaName(label: string): string {
  const name = `contract_${label}_${randomBytes(5).toString("hex")}`;
  created.push(name);
  return name;
}

/** Run one statement on a short-lived connection. */
export async function adminQuery(text: string, values?: unknown[]): Promise<pg.QueryResult> {
  const client = new pg.Client({ connectionString: PG_URL });
  await client.connect();
  try {
    return await client.query(text, values);
  } finally {
    await client.end();
  }
}

export async function dropCreatedSchemas(): Promise<void> {
  if (NO_PG) return;
  for (const name of created.splice(0)) {
    await adminQuery(`DROP SCHEMA IF EXISTS "${name}" CASCADE`);
  }
}
