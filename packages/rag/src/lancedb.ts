/**
 * A vector store over LanceDB: a directory on disk, or an object store it knows.
 *
 * Public from the `loopzero-rag/lancedb` sub-path, so the main entry does not need the package.
 */
import { type Connection, connect, type Table } from "@lancedb/lancedb";
import {
  checkVectorDimension,
  type VectorFilter,
  type VectorMatch,
  type VectorMetadataValue,
  type VectorQuery,
  type VectorRecord,
  type VectorStore,
  vectorIndexName,
  vectorStoreCall,
} from "loopzero-sdk";
import { DEFAULT_LIMIT } from "./internal/vectors.js";

export interface LanceVectorStoreOptions {
  /** Where the tables are: a directory, or a URI LanceDB takes. Each index is one table. */
  uri: string;
}

/**
 * What LanceDB takes in a table name. A name that fits is the table's name; any other index gets a
 * table named after it with a hash of the whole name (`vectorIndexName`).
 */
const TABLE_NAME = /^[A-Za-z0-9_.-]+$/;

/**
 * One row. Metadata keys differ between records and columns do not, so each pair is also an entry
 * of `pairs`, which is what a filter looks in.
 */
interface Row extends Record<string, unknown> {
  id: string;
  vector: number[];
  text: string;
  metadata: string;
  pairs: string[];
}

function pair(key: string, value: VectorMetadataValue): string {
  return JSON.stringify([key, value]);
}

function literal(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function rowOf({ id, vector, text, metadata = {} }: VectorRecord): Row {
  // Never empty, because LanceDB reads the type of a new column from its first value.
  const pairs = ["", ...Object.entries(metadata).map(([key, value]) => pair(key, value))];
  return { id, vector: [...vector], text, metadata: JSON.stringify(metadata), pairs };
}

function predicateOf(filter: VectorFilter): string {
  return Object.entries(filter)
    .map(([key, wanted]) => {
      const pairs = [wanted].flat().map((value) => literal(pair(key, value)));
      return pairs.length === 0 ? "false" : `array_has_any(pairs, [${pairs.join(", ")}])`;
    })
    .join(" AND ");
}

/** How many names one `tableNames` call asks for. The listing is paged, so this is not a limit. */
const TABLE_PAGE = 10_000;

/** Whether the connection has a table of that name, reading every page of the listing. */
async function hasTable(connection: Connection, name: string): Promise<boolean> {
  let startAfter: string | undefined;
  for (;;) {
    const names = await connection.tableNames({ startAfter, limit: TABLE_PAGE });
    if (names.includes(name)) return true;
    if (names.length < TABLE_PAGE) return false;
    startAfter = names.at(-1);
  }
}

async function dimensionOf(table: Table): Promise<number> {
  const schema = await table.schema();
  const type = schema.fields.find(({ name }) => name === "vector")?.type as { listSize?: number };
  return type.listSize ?? 0;
}

class LanceVectorStore implements VectorStore {
  private connection: Promise<Connection> | undefined;

  constructor(private readonly uri: string) {}

  private connected(): Promise<Connection> {
    this.connection ??= connect(this.uri);
    this.connection.catch(() => {
      this.connection = undefined;
    });
    return this.connection;
  }

  private async table(index: string): Promise<Table | undefined> {
    const name = tableName(index);
    const connection = await this.connected();
    try {
      return await connection.openTable(name);
    } catch (error) {
      // LanceDB reports a missing table only in the message, so the listing decides: a table that
      // is there and still fails to open is a real failure.
      if (await hasTable(connection, name)) throw error;
      return undefined;
    }
  }

  upsert(index: string, records: readonly VectorRecord[]): Promise<void> {
    return vectorStoreCall("lancedb", "upsert", index, () => this.upsertRows(index, records));
  }

  query(index: string, query: VectorQuery): Promise<VectorMatch[]> {
    return vectorStoreCall("lancedb", "query", index, () => this.search(index, query));
  }

  delete(index: string, ids: readonly string[]): Promise<void> {
    return vectorStoreCall("lancedb", "delete", index, () => this.deleteRows(index, ids));
  }

  deleteIndex(index: string): Promise<void> {
    return vectorStoreCall("lancedb", "deleteIndex", index, () => this.dropTable(index));
  }

  private async upsertRows(index: string, records: readonly VectorRecord[]): Promise<void> {
    const table = await this.table(index);
    const [first] = records;
    if (first === undefined) return;
    const dimension = table === undefined ? first.vector.length : await dimensionOf(table);
    for (const { vector } of records) checkVectorDimension(index, dimension, vector);
    // The last record of an id wins. LanceDB refuses two for one row.
    const rows = [...new Map(records.map((record) => [record.id, rowOf(record)])).values()];
    if (table === undefined) {
      await (await this.connected()).createTable(tableName(index), rows);
      return;
    }
    await table.mergeInsert("id").whenMatchedUpdateAll().whenNotMatchedInsertAll().execute(rows);
  }

  private async search(
    index: string,
    { vector, limit = DEFAULT_LIMIT, filter = {} }: VectorQuery,
  ): Promise<VectorMatch[]> {
    const table = await this.table(index);
    if (table === undefined) return [];
    checkVectorDimension(index, await dimensionOf(table), vector);
    const search = table
      .vectorSearch([...vector])
      .distanceType("cosine")
      .limit(limit);
    const predicate = predicateOf(filter);
    const rows = await (predicate === "" ? search : search.where(predicate)).toArray();
    return rows.map((row) => ({
      id: row.id,
      score: 1 - row._distance,
      text: row.text,
      metadata: JSON.parse(row.metadata),
    }));
  }

  private async deleteRows(index: string, ids: readonly string[]): Promise<void> {
    const table = await this.table(index);
    if (table === undefined || ids.length === 0) return;
    await table.delete(`id IN (${ids.map(literal).join(", ")})`);
  }

  private async dropTable(index: string): Promise<void> {
    if ((await this.table(index)) !== undefined) {
      await (await this.connected()).dropTable(tableName(index));
    }
  }
}

/** The longest table name LanceDB 0.42 accepts; earlier versions took longer ones. */
const MAX_TABLE_NAME = 128;

function tableName(index: string): string {
  return vectorIndexName(index, { keep: TABLE_NAME, maxLength: MAX_TABLE_NAME });
}

export function createLanceVectorStore({ uri }: LanceVectorStoreOptions): VectorStore {
  return new LanceVectorStore(uri);
}
