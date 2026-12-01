import {
  listMemoryFacts,
  type MemoryContext,
  type MemorySettings,
  type SessionRecord,
} from "loopzero-sdk";
import { ConfigurationError } from "loopzero-sdk/errors";

import { PostgresTargetNotEmptyError } from "./errors.js";
import type { PostgresMemory } from "./postgres-memory.js";
import type { PostgresSessionStore } from "./postgres-session-store.js";

/** The slice of `node:sqlite` this module reads with. */
interface SqliteDatabase {
  prepare(sql: string): { all(...params: unknown[]): unknown[] };
  close(): void;
}
type SqliteModule = {
  DatabaseSync: new (path: string, options: { readOnly: boolean }) => SqliteDatabase;
};

/**
 * Open a SQLite file read-only with Node's built-in driver. Loaded through `getBuiltinModule`
 * rather than an import so a bundler never rewrites the specifier, as the SDK does.
 */
function openReadOnly(filePath: string): SqliteDatabase {
  try {
    const mod = process.getBuiltinModule("node:sqlite") as SqliteModule | undefined;
    if (mod === undefined) throw new Error("node:sqlite is unavailable in this Node.js");
    return new mod.DatabaseSync(filePath, { readOnly: true });
  } catch (cause) {
    throw new ConfigurationError(`cannot open SQLite session file "${filePath}" read-only`, {
      cause,
    });
  }
}

/**
 * What {@link importSqliteSessions} copied.
 *
 * @public
 */
export interface SessionImportSummary {
  /** Agents copied, with how many records each. */
  readonly agents: Readonly<Record<string, number>>;
  readonly records: number;
}

/**
 * Copy every session in a `SqliteSessionStore` file into `target`, keeping each agent's records in
 * their original order (one append, so one transaction, per agent).
 *
 * Run it while nothing writes to either store. It refuses, before copying anything, when any of the
 * file's agents already has records in `target` (`PostgresTargetNotEmptyError`), so a second run
 * never doubles a history; the SQLite file is opened read-only and never changed.
 *
 * @public
 */
export async function importSqliteSessions(options: {
  /** The `filePath` the `SqliteSessionStore` was opened with. */
  readonly sqliteFilePath: string;
  readonly target: PostgresSessionStore;
}): Promise<SessionImportSummary> {
  const db = openReadOnly(options.sqliteFilePath);
  let byAgent: Map<string, SessionRecord[]>;
  try {
    const rows = db
      .prepare("SELECT agent_id, record FROM session_records ORDER BY agent_id, seq")
      .all() as Array<{ agent_id: string; record: string }>;
    byAgent = new Map();
    for (const row of rows) {
      const list = byAgent.get(row.agent_id) ?? [];
      list.push(JSON.parse(row.record) as SessionRecord);
      byAgent.set(row.agent_id, list);
    }
  } finally {
    db.close();
  }
  for (const agentId of byAgent.keys()) {
    if ((await options.target.readRecords(agentId)).length > 0) {
      throw new PostgresTargetNotEmptyError(
        options.target.schemaName,
        `session_records of agent "${agentId}"`,
      );
    }
  }
  const agents: Record<string, number> = {};
  for (const [agentId, records] of byAgent) {
    await options.target.appendRecords(agentId, records);
    agents[agentId] = records.length;
  }
  return { agents, records: Object.values(agents).reduce((a, b) => a + b, 0) };
}

/**
 * Copy the SDK's built-in markdown memory (`listMemoryFacts(cwd, settings)`) into `memory`, under
 * `context` (its `userId` at least). Each fact keeps its id from the markdown store, so running the
 * import again adds only what is new. With an embedder on `memory`, each fact is embedded as it is
 * copied. The markdown files are only read.
 *
 * @public
 */
export async function importMarkdownMemory(options: {
  readonly cwd: string;
  /** The `memory` settings given to `Agent.create`; only their location fields matter. */
  readonly settings?: Partial<MemorySettings>;
  readonly memory: PostgresMemory;
  readonly context: MemoryContext;
}): Promise<{ imported: number; skipped: number }> {
  const facts = await listMemoryFacts(options.cwd, options.settings);
  return options.memory.importFacts(
    facts.map((f) => ({
      sourceId: f.id,
      text: f.text,
      ...(f.modified !== undefined ? { modified: f.modified } : {}),
    })),
    options.context,
  );
}
