import { once } from "node:events";
import { createReadStream, createWriteStream } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { createInterface } from "node:readline";

import {
  PostgresBackupFormatError,
  PostgresSchemaTooNewError,
  PostgresTargetNotEmptyError,
} from "./errors.js";
import {
  BACKUP_FAMILIES,
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  type BackupFamily,
  type BackupTable,
} from "./internal/backup-catalog.js";
import { applyMigrations, trackVersion } from "./internal/migrations.js";
import type { PostgresPoolClient } from "./internal/pool.js";
import { type PostgresConnectionOptions, PostgresStoreBase } from "./internal/store-base.js";
import { ensureVectorExtension } from "./internal/vector-extension.js";

/**
 * Options for {@link backupPostgresStore} and {@link restorePostgresStore}.
 *
 * @public
 */
export interface PostgresBackupOptions extends PostgresConnectionOptions {
  /** The backup file: written by a backup (replaced atomically), read by a restore. */
  readonly filePath: string;
}

/**
 * What a backup or a restore covered.
 *
 * @public
 */
export interface PostgresBackupSummary {
  readonly schemaName: string;
  /** Each family found in the schema, with its schema version. */
  readonly families: Readonly<Record<string, number>>;
  /** Rows copied per table. */
  readonly rows: Readonly<Record<string, number>>;
}

interface BackupHeader {
  readonly format: string;
  readonly formatVersion: number;
  readonly schemaName: string;
  readonly createdAt: string;
  readonly families: Record<string, number>;
}

const PAGE = 1000;
const INSERT_BATCH = 500;

function columnList(table: BackupTable): string {
  return table.columns.map((c) => `"${c}"`).join(", ");
}

/** Reads and writes backup files over one schema. Owns no migrations of its own. */
class BackupRunner extends PostgresStoreBase {
  constructor(options: PostgresConnectionOptions) {
    super("PostgreSQL backup", options, []);
  }

  /** The families present in the schema, with the version their ledger records. */
  private async presentFamilies(client: PostgresPoolClient): Promise<Record<string, number>> {
    const found: Record<string, number> = {};
    for (const { track } of BACKUP_FAMILIES) {
      const { rows } = await client.query("SELECT to_regclass($1) IS NOT NULL AS present", [
        `${this.quotedSchema}.${track.ledgerTable}`,
      ]);
      if ((rows[0] as { present: boolean }).present !== true) continue;
      const version = await client.query(
        `SELECT COALESCE(max(version), 0) AS version FROM ${this.quotedSchema}.${track.ledgerTable}`,
      );
      found[track.family] = (version.rows[0] as { version: number }).version;
    }
    return found;
  }

  /** Write every row of one table, paging by its key inside the caller's snapshot. */
  private async dumpTable(
    client: PostgresPoolClient,
    table: BackupTable,
    write: (line: string) => Promise<void>,
  ): Promise<number> {
    const keys = table.key.map((k) => `"${k}"`).join(", ");
    let after: unknown[] | undefined;
    let count = 0;
    for (;;) {
      const where =
        after === undefined
          ? ""
          : `WHERE (${keys}) > (${after.map((_, i) => `$${i + 1}`).join(", ")})`;
      const { rows } = await client.query(
        `SELECT row_to_json(t) AS row FROM (SELECT ${columnList(table)} FROM ${this.quotedSchema}.${table.name} ${where} ORDER BY ${keys} LIMIT ${PAGE}) t`,
        after ?? [],
      );
      for (const { row } of rows as Array<{ row: Record<string, unknown> }>) {
        await write(JSON.stringify({ table: table.name, row }));
        after = table.key.map((k) => row[k]);
        count++;
      }
      if (rows.length < PAGE) return count;
    }
  }

  async backup(filePath: string): Promise<PostgresBackupSummary> {
    const partial = `${filePath}.partial`;
    const out = createWriteStream(partial, { encoding: "utf8", mode: 0o600 });
    const write = async (line: string): Promise<void> => {
      if (!out.write(`${line}\n`)) await once(out, "drain");
    };
    try {
      const summary = await this.transaction("backup", async (client) => {
        await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
        const families = await this.presentFamilies(client);
        const header: BackupHeader = {
          format: BACKUP_FORMAT,
          formatVersion: BACKUP_FORMAT_VERSION,
          schemaName: this.schemaName,
          createdAt: new Date().toISOString(),
          families,
        };
        await write(JSON.stringify(header));
        const rows: Record<string, number> = {};
        for (const family of BACKUP_FAMILIES) {
          if (families[family.track.family] === undefined) continue;
          for (const table of family.tables)
            rows[table.name] = await this.dumpTable(client, table, write);
        }
        const total = Object.values(rows).reduce((a, b) => a + b, 0);
        await write(JSON.stringify({ end: true, rows: total }));
        return { schemaName: this.schemaName, families, rows };
      });
      out.end();
      await once(out, "finish");
      await rename(partial, filePath);
      return summary;
    } catch (err) {
      out.destroy();
      await rm(partial, { force: true });
      throw err;
    }
  }

  async restore(filePath: string): Promise<PostgresBackupSummary> {
    const lines = createInterface({
      input: createReadStream(filePath, "utf8"),
      crlfDelay: Infinity,
    });
    const iterator = lines[Symbol.asyncIterator]();
    try {
      const header = parseHeader(filePath, (await iterator.next()).value as string | undefined);
      const families = BACKUP_FAMILIES.filter((f) => header.families[f.track.family] !== undefined);
      await this.migrateFamilies(families, header.families);
      const rows = await this.transaction("restore", async (client) => {
        await this.assertEmpty(client, families);
        const counts = await this.load(client, filePath, iterator, families);
        for (const table of families.flatMap((f) => f.tables)) {
          if (table.serial === undefined || (counts[table.name] ?? 0) === 0) continue;
          await client.query(
            `SELECT setval(pg_get_serial_sequence($1, $2), (SELECT max("${table.serial}") FROM ${this.quotedSchema}.${table.name}))`,
            [`${this.quotedSchema}.${table.name}`, table.serial],
          );
        }
        return counts;
      });
      return { schemaName: this.schemaName, families: header.families, rows };
    } finally {
      lines.close();
    }
  }

  /** Create the target's tables at this release's version; refuse a backup from a newer one. */
  private async migrateFamilies(
    families: readonly BackupFamily[],
    versions: Record<string, number>,
  ): Promise<void> {
    for (const { track } of families) {
      const version = versions[track.family] ?? 0;
      if (version > trackVersion(track)) {
        throw new PostgresSchemaTooNewError(
          this.schemaName,
          version,
          trackVersion(track),
          track.family,
        );
      }
    }
    await this.transactionFree(async (client) => {
      for (const { track } of families) {
        if (track.family === "memory_vectors") await ensureVectorExtension(client, this.schemaName);
        await applyMigrations(client, this.schemaName, this.quotedSchema, track);
      }
    });
  }

  private async assertEmpty(
    client: PostgresPoolClient,
    families: readonly BackupFamily[],
  ): Promise<void> {
    for (const table of families.flatMap((f) => f.tables)) {
      const { rows } = await client.query(
        `SELECT EXISTS (SELECT 1 FROM ${this.quotedSchema}.${table.name}) AS occupied`,
      );
      if ((rows[0] as { occupied: boolean }).occupied) {
        throw new PostgresTargetNotEmptyError(this.schemaName, table.name);
      }
    }
  }

  /** Insert the body of the file in batches, then check its end marker. */
  private async load(
    client: PostgresPoolClient,
    filePath: string,
    lines: AsyncIterator<string>,
    families: readonly BackupFamily[],
  ): Promise<Record<string, number>> {
    const tables = new Map(families.flatMap((f) => f.tables).map((t) => [t.name, t]));
    const loader = new RowLoader(client, this.quotedSchema, [...tables.keys()]);
    for (let lineNumber = 2; ; lineNumber++) {
      const next = await lines.next();
      if (next.done === true) {
        throw new PostgresBackupFormatError(
          filePath,
          lineNumber,
          "file ends without its end marker",
        );
      }
      const entry = parseLine(filePath, lineNumber, next.value);
      if ("end" in entry) return loader.finish(filePath, lineNumber, entry.rows);
      const table = tables.get(entry.table);
      if (table === undefined) {
        throw new PostgresBackupFormatError(
          filePath,
          lineNumber,
          `table "${entry.table}" is not part of the families in the header`,
        );
      }
      await loader.add(table, entry.row);
    }
  }

  /** Run `body` on a dedicated connection without wrapping it in a transaction of ours. */
  private async transactionFree(
    body: (client: PostgresPoolClient) => Promise<void>,
  ): Promise<void> {
    let client: PostgresPoolClient;
    try {
      client = await this.pool().connect();
    } catch (err) {
      this.fail("restore", err);
    }
    try {
      await body(client);
      client.release();
    } catch (err) {
      client.release(err instanceof Error ? err : true);
      this.fail("restore", err);
    }
  }
}

/** Batches restored rows per table and inserts each batch with one statement. */
class RowLoader {
  private batch: { table: BackupTable; rows: unknown[] } | undefined;
  private readonly counts: Record<string, number>;

  constructor(
    private readonly client: PostgresPoolClient,
    private readonly quotedSchema: string,
    tableNames: readonly string[],
  ) {
    this.counts = Object.fromEntries(tableNames.map((n) => [n, 0]));
  }

  async add(table: BackupTable, row: unknown): Promise<void> {
    if (this.batch !== undefined && this.batch.table !== table) await this.flush();
    this.batch ??= { table, rows: [] };
    this.batch.rows.push(row);
    if (this.batch.rows.length >= INSERT_BATCH) await this.flush();
  }

  /** Insert what is left and check the row count the end marker carries. */
  async finish(
    filePath: string,
    lineNumber: number,
    expected: number,
  ): Promise<Record<string, number>> {
    await this.flush();
    const total = Object.values(this.counts).reduce((a, b) => a + b, 0);
    if (expected !== total) {
      throw new PostgresBackupFormatError(
        filePath,
        lineNumber,
        `end marker counts ${expected} rows, the file held ${total}`,
      );
    }
    return this.counts;
  }

  private async flush(): Promise<void> {
    const batch = this.batch;
    this.batch = undefined;
    if (batch === undefined || batch.rows.length === 0) return;
    const { table, rows } = batch;
    const target = `${this.quotedSchema}.${table.name}`;
    await this.client.query(
      `INSERT INTO ${target} (${columnList(table)}) SELECT ${columnList(table)} FROM json_populate_recordset(NULL::${target}, $1::json)`,
      [JSON.stringify(rows)],
    );
    this.counts[table.name] = (this.counts[table.name] ?? 0) + rows.length;
  }
}

function parseHeader(filePath: string, line: string | undefined): BackupHeader {
  let header: Partial<BackupHeader>;
  try {
    header = JSON.parse(line ?? "") as Partial<BackupHeader>;
  } catch {
    throw new PostgresBackupFormatError(filePath, 1, "the first line is not a JSON header");
  }
  if (header.format !== BACKUP_FORMAT || header.formatVersion !== BACKUP_FORMAT_VERSION) {
    throw new PostgresBackupFormatError(
      filePath,
      1,
      `expected format ${BACKUP_FORMAT} version ${BACKUP_FORMAT_VERSION}, found ${String(header.format)} version ${String(header.formatVersion)}`,
    );
  }
  const families = header.families ?? {};
  const unknown = Object.keys(families).filter(
    (f) => !BACKUP_FAMILIES.some((b) => b.track.family === f),
  );
  if (unknown.length > 0) {
    throw new PostgresBackupFormatError(filePath, 1, `unknown families: ${unknown.join(", ")}`);
  }
  return header as BackupHeader;
}

function parseLine(
  filePath: string,
  lineNumber: number,
  line: string,
): { table: string; row: unknown } | { end: true; rows: number } {
  try {
    const entry = JSON.parse(line) as {
      table?: unknown;
      row?: unknown;
      end?: unknown;
      rows?: unknown;
    };
    if (entry.end === true && typeof entry.rows === "number")
      return { end: true, rows: entry.rows };
    if (typeof entry.table === "string" && typeof entry.row === "object" && entry.row !== null) {
      return { table: entry.table, row: entry.row };
    }
  } catch {
    // Reported below with the line number, which is what the reader needs.
  }
  throw new PostgresBackupFormatError(
    filePath,
    lineNumber,
    "not a row or end entry of this format",
  );
}

/**
 * Copy every storage family found in one schema into a backup file: one JSON header line, one line
 * per row, and an end marker with the row count. The copy is read from one snapshot (`REPEATABLE
 * READ`), so the stores may keep working while it runs. The file is written beside its target and
 * renamed into place, so a failed backup never leaves a truncated file under `filePath`.
 *
 * Restore it with {@link restorePostgresStore}, into the same schema name or another.
 *
 * @public
 */
export async function backupPostgresStore(
  options: PostgresBackupOptions,
): Promise<PostgresBackupSummary> {
  const runner = new BackupRunner(options);
  try {
    return await runner.backup(options.filePath);
  } finally {
    await runner.dispose();
  }
}

/**
 * Load a file written by {@link backupPostgresStore} into the schema named in `options` (not the
 * one in the file), creating its tables at this release's version first. Every table it fills must
 * be empty, or the call fails with `PostgresTargetNotEmptyError`. The load is one transaction: a
 * truncated or altered file (`PostgresBackupFormatError`) leaves the target as it was.
 *
 * @public
 */
export async function restorePostgresStore(
  options: PostgresBackupOptions,
): Promise<PostgresBackupSummary> {
  const runner = new BackupRunner(options);
  try {
    return await runner.restore(options.filePath);
  } finally {
    await runner.dispose();
  }
}
