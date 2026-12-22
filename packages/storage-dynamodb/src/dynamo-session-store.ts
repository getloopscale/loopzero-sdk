import {
  type AttributeValue,
  BatchWriteItemCommand,
  CreateTableCommand,
  DeleteItemCommand,
  DescribeTableCommand,
  DynamoDBClient,
  type DynamoDBClientConfig,
  GetItemCommand,
  PutItemCommand,
  QueryCommand,
  UpdateItemCommand,
  type WriteRequest,
} from "@aws-sdk/client-dynamodb";
import {
  type ExpiringLeaseBackend,
  ExpiringLeases,
  type ExpiringLeasesOptions,
  type ForkRecordsOptions,
  type ForkRecordsResult,
  SessionForkError,
  type SessionRecord,
  type SessionStore,
  selectForkedRecords,
} from "loopzero-sdk";

import { DynamoStorageError, type DynamoStorageOperation, isConditionFailed } from "./errors.js";

/** Options for {@link DynamoSessionStore}. @public */
export interface DynamoSessionStoreOptions {
  /** A client you created. The store never destroys it. */
  readonly client?: DynamoDBClient;
  /** Configuration for a client the store creates and destroys on `dispose`. */
  readonly clientConfig?: DynamoDBClientConfig;
  /**
   * The table: partition key `pk` and sort key `sk`, both strings. Default `"loopzero_sessions"`.
   * One table holds every agent, so several stores can share it.
   */
  readonly tableName?: string;
  /**
   * Create the table, on demand billing, when the first call finds it missing. Default `false`: a
   * table in a real account belongs to your infrastructure code.
   */
  readonly createTable?: boolean;
  /** How the single-writer lease expires and renews. Default 30 s, renewed every 10 s. */
  readonly lease?: ExpiringLeasesOptions;
}

/** Bytes of a batch per item, well under DynamoDB's 400 KB item limit. */
const CHUNK_BYTES = 350_000;
/** Sorts after every chunk of its batch: `~` comes after the digits. */
const DONE = "~done";

function pad(value: number, width: number): string {
  return String(value).padStart(width, "0");
}

function batchKey(seq: number): string {
  return `b#${pad(seq, 12)}#`;
}

function chunksOf(records: readonly SessionRecord[]): Buffer[] {
  const bytes = Buffer.from(JSON.stringify(records.map((r) => JSON.stringify(r))), "utf8");
  const chunks: Buffer[] = [];
  for (let start = 0; start < bytes.length; start += CHUNK_BYTES) {
    chunks.push(bytes.subarray(start, start + CHUNK_BYTES));
  }
  return chunks;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Items of the batch rows grouped by batch, in key order, with whether each has its marker. */
function groupBatches(
  items: readonly Record<string, AttributeValue>[],
): { chunks: Buffer[]; done: boolean }[] {
  const batches = new Map<string, { chunks: Buffer[]; done: boolean }>();
  for (const item of items) {
    const sk = item.sk?.S ?? "";
    const prefix = sk.slice(0, sk.lastIndexOf("#") + 1);
    const batch = batches.get(prefix) ?? { chunks: [], done: false };
    batches.set(prefix, batch);
    if (sk.endsWith(DONE)) batch.done = true;
    else batch.chunks.push(Buffer.from(item.chunk?.B ?? new Uint8Array()));
  }
  return [...batches.values()];
}

/**
 * A {@link SessionStore} that keeps the native session records in DynamoDB. Pass it as
 * `local.sessionStore`.
 *
 * Each append takes the next number from a counter per agent and writes the batch as binary chunks
 * under that number, then a marker item. A read takes only batches that have their marker, so a
 * batch is seen whole or not at all, at any size, without a transaction. Reads are strongly
 * consistent. Records are kept as their JSON text and come back exactly as appended. A read that
 * cannot reach DynamoDB rejects with {@link DynamoStorageError} instead of returning `[]`.
 *
 * The single-writer lease is an item with an expiry that the holder renews. Expiry is compared with
 * the clocks of the hosts, since DynamoDB offers no server time, so keep them synchronised. A second
 * store asking for a held agent gets `SessionBusyError`; a holder that dies stops renewing, and the
 * lease ends when the expiry passes.
 *
 * @public
 */
export class DynamoSessionStore implements SessionStore {
  readonly tableName: string;
  private readonly client: DynamoDBClient;
  private readonly ownsClient: boolean;
  private readonly leases: ExpiringLeases;
  private tableReady: Promise<void> | undefined;

  constructor(private readonly options: DynamoSessionStoreOptions = {}) {
    if (options.client !== undefined && options.clientConfig !== undefined) {
      throw new TypeError("DynamoSessionStore: give `client` or `clientConfig`, not both");
    }
    this.tableName = options.tableName ?? "loopzero_sessions";
    this.ownsClient = options.client === undefined;
    this.client = options.client ?? new DynamoDBClient(options.clientConfig ?? {});
    const backend: ExpiringLeaseBackend = {
      claim: async (agentId, token, ttlMs) => {
        const now = Date.now();
        try {
          await this.send("acquire", agentId, () =>
            this.client.send(
              new PutItemCommand({
                TableName: this.tableName,
                Item: {
                  ...this.key(agentId, "lease"),
                  token: { S: token },
                  expiresAt: { N: String(now + ttlMs) },
                },
                ConditionExpression: "attribute_not_exists(pk) OR expiresAt <= :now",
                ExpressionAttributeValues: { ":now": { N: String(now) } },
              }),
            ),
          );
          return true;
        } catch (error) {
          if (isConditionFailed((error as DynamoStorageError).cause)) return false;
          throw error;
        }
      },
      renew: async (agentId, token, ttlMs) => {
        try {
          await this.send("acquire", agentId, () =>
            this.client.send(
              new UpdateItemCommand({
                TableName: this.tableName,
                Key: this.key(agentId, "lease"),
                UpdateExpression: "SET expiresAt = :expiresAt",
                ConditionExpression: "#token = :token",
                ExpressionAttributeNames: { "#token": "token" },
                ExpressionAttributeValues: {
                  ":expiresAt": { N: String(Date.now() + ttlMs) },
                  ":token": { S: token },
                },
              }),
            ),
          );
          return true;
        } catch (error) {
          if (isConditionFailed((error as DynamoStorageError).cause)) return false;
          throw error;
        }
      },
      drop: async (agentId, token) => {
        try {
          await this.send("release", agentId, () =>
            this.client.send(
              new DeleteItemCommand({
                TableName: this.tableName,
                Key: this.key(agentId, "lease"),
                ConditionExpression: "#token = :token",
                ExpressionAttributeNames: { "#token": "token" },
                ExpressionAttributeValues: { ":token": { S: token } },
              }),
            ),
          );
        } catch (error) {
          // Someone else holds it now: it is not ours to remove.
          if (!isConditionFailed((error as DynamoStorageError).cause)) throw error;
        }
      },
    };
    this.leases = new ExpiringLeases(`dynamodb:${this.tableName}`, backend, options.lease);
  }

  async readRecords(agentId: string): Promise<SessionRecord[]> {
    const items: Record<string, AttributeValue>[] = [];
    let start: Record<string, AttributeValue> | undefined;
    do {
      const page = await this.send("readRecords", agentId, () =>
        this.client.send(
          new QueryCommand({
            TableName: this.tableName,
            KeyConditionExpression: "pk = :pk AND begins_with(sk, :batch)",
            ExpressionAttributeValues: { ":pk": { S: this.pk(agentId) }, ":batch": { S: "b#" } },
            ConsistentRead: true,
            ExclusiveStartKey: start,
          }),
        ),
      );
      items.push(...(page.Items ?? []));
      start = page.LastEvaluatedKey;
    } while (start !== undefined);
    return this.recordsFrom(items);
  }

  async appendRecords(agentId: string, records: readonly SessionRecord[]): Promise<void> {
    if (records.length === 0) return;
    const head = await this.send("appendRecords", agentId, () =>
      this.client.send(
        new UpdateItemCommand({
          TableName: this.tableName,
          Key: this.key(agentId, "head"),
          UpdateExpression: "ADD seq :one",
          ExpressionAttributeValues: { ":one": { N: "1" } },
          ReturnValues: "UPDATED_NEW",
        }),
      ),
    );
    await this.writeBatch("appendRecords", agentId, Number(head.Attributes?.seq?.N), records);
  }

  async readOwner(agentId: string): Promise<string | undefined> {
    const result = await this.send("readOwner", agentId, () =>
      this.client.send(
        new GetItemCommand({
          TableName: this.tableName,
          Key: this.key(agentId, "owner"),
          ConsistentRead: true,
        }),
      ),
    );
    return result.Item?.ownerId?.S;
  }

  async writeOwner(agentId: string, ownerId: string): Promise<void> {
    await this.send("writeOwner", agentId, () =>
      this.client.send(
        new PutItemCommand({
          TableName: this.tableName,
          Item: { ...this.key(agentId, "owner"), ownerId: { S: ownerId } },
        }),
      ),
    );
  }

  /**
   * Copy `sourceAgentId`'s records, or the part `options` selects, into `targetAgentId`, which must
   * never have been written. The fork creates the target's counter with a conditional put, so an
   * append to the target can only take a later number; the source is only read.
   */
  async forkRecords(
    sourceAgentId: string,
    targetAgentId: string,
    options?: ForkRecordsOptions,
  ): Promise<ForkRecordsResult> {
    if (sourceAgentId === targetAgentId) {
      throw new SessionForkError(
        `forkRecords: source and target are both "${sourceAgentId}"; a fork writes a new session`,
        "session_fork_same_session",
      );
    }
    const selected = selectForkedRecords(await this.readRecords(sourceAgentId), options);
    if (selected.length === 0) {
      if ((await this.readRecords(targetAgentId)).length > 0) this.targetExists(targetAgentId);
      return { copied: 0 };
    }
    try {
      await this.send("forkRecords", targetAgentId, () =>
        this.client.send(
          new PutItemCommand({
            TableName: this.tableName,
            Item: { ...this.key(targetAgentId, "head"), seq: { N: "1" } },
            ConditionExpression: "attribute_not_exists(pk)",
          }),
        ),
      );
    } catch (error) {
      if (isConditionFailed((error as DynamoStorageError).cause)) this.targetExists(targetAgentId);
      throw error;
    }
    await this.writeBatch("forkRecords", targetAgentId, 1, selected);
    return { copied: selected.length };
  }

  /** Take the single-writer lease on `agentId`; `SessionBusyError` when another store holds it. */
  acquire(agentId: string): Promise<void> {
    return this.leases.acquire(agentId);
  }

  /** Give up the lease on `agentId`; rejects when it expired while held. */
  async release(agentId: string): Promise<void> {
    try {
      await this.leases.release(agentId);
    } catch (error) {
      if (error instanceof DynamoStorageError) throw error;
      throw new DynamoStorageError("release", this.tableName, error, agentId);
    }
  }

  /** Release every lease this store holds and destroy the client it created. */
  async dispose(): Promise<void> {
    try {
      await this.leases.releaseAll();
    } finally {
      if (this.ownsClient) this.client.destroy();
    }
  }

  private targetExists(targetAgentId: string): never {
    throw new SessionForkError(
      `forkRecords: target session "${targetAgentId}" already has records; fork into a new id`,
      "session_fork_target_exists",
    );
  }

  /** The records of every batch that has its marker, in batch order. */
  private recordsFrom(items: readonly Record<string, AttributeValue>[]): SessionRecord[] {
    const records: SessionRecord[] = [];
    for (const batch of groupBatches(items)) {
      if (!batch.done) continue;
      const rows = JSON.parse(Buffer.concat(batch.chunks).toString("utf8")) as string[];
      for (const row of rows) records.push(JSON.parse(row) as SessionRecord);
    }
    return records;
  }

  private async writeBatch(
    operation: DynamoStorageOperation,
    agentId: string,
    seq: number,
    records: readonly SessionRecord[],
  ): Promise<void> {
    const prefix = batchKey(seq);
    const requests: WriteRequest[] = chunksOf(records).map((chunk, index) => ({
      PutRequest: {
        Item: {
          pk: { S: this.pk(agentId) },
          sk: { S: `${prefix}${pad(index, 6)}` },
          chunk: { B: chunk },
        },
      },
    }));
    for (let start = 0; start < requests.length; start += 25) {
      await this.writeUntilProcessed(operation, agentId, requests.slice(start, start + 25));
    }
    // The marker goes last: until it is written, readers skip the batch.
    await this.send(operation, agentId, () =>
      this.client.send(
        new PutItemCommand({
          TableName: this.tableName,
          Item: { pk: { S: this.pk(agentId) }, sk: { S: `${prefix}${DONE}` } },
        }),
      ),
    );
  }

  /** Write up to 25 items, retrying the ones DynamoDB left unprocessed, with backoff. */
  private async writeUntilProcessed(
    operation: DynamoStorageOperation,
    agentId: string,
    requests: WriteRequest[],
  ): Promise<void> {
    let pending = requests;
    for (let attempt = 0; attempt < 8; attempt++) {
      if (attempt > 0) await sleep(Math.min(50 * 2 ** attempt, 2_000));
      const result = await this.send(operation, agentId, () =>
        this.client.send(
          new BatchWriteItemCommand({ RequestItems: { [this.tableName]: pending } }),
        ),
      );
      pending = result.UnprocessedItems?.[this.tableName] ?? [];
      if (pending.length === 0) return;
    }
    throw new DynamoStorageError(
      operation,
      this.tableName,
      new Error(`${pending.length} chunk writes stayed unprocessed after 8 attempts`),
      agentId,
    );
  }

  private pk(agentId: string): string {
    return `agent#${agentId}`;
  }

  private key(agentId: string, kind: "head" | "owner" | "lease"): Record<string, AttributeValue> {
    return { pk: { S: this.pk(agentId) }, sk: { S: kind } };
  }

  /** Run one request, after the table check, wrapping a failure in {@link DynamoStorageError}. */
  private async send<T>(
    operation: DynamoStorageOperation,
    agentId: string,
    request: () => Promise<T>,
  ): Promise<T> {
    await this.ready(operation, agentId);
    try {
      return await request();
    } catch (error) {
      throw new DynamoStorageError(operation, this.tableName, error, agentId);
    }
  }

  private ready(operation: DynamoStorageOperation, agentId: string): Promise<void> {
    if (this.options.createTable !== true) return Promise.resolve();
    if (this.tableReady === undefined) {
      this.tableReady = this.createTableIfMissing().catch((error: unknown) => {
        this.tableReady = undefined;
        throw new DynamoStorageError(operation, this.tableName, error, agentId);
      });
    }
    return this.tableReady;
  }

  private async createTableIfMissing(): Promise<void> {
    if ((await this.tableStatus()) !== undefined) return;
    try {
      await this.client.send(
        new CreateTableCommand({
          TableName: this.tableName,
          AttributeDefinitions: [
            { AttributeName: "pk", AttributeType: "S" },
            { AttributeName: "sk", AttributeType: "S" },
          ],
          KeySchema: [
            { AttributeName: "pk", KeyType: "HASH" },
            { AttributeName: "sk", KeyType: "RANGE" },
          ],
          BillingMode: "PAY_PER_REQUEST",
        }),
      );
    } catch (error) {
      // Another store created it first.
      if (!(error instanceof Error && error.name === "ResourceInUseException")) throw error;
    }
    for (let attempt = 0; attempt < 60; attempt++) {
      if ((await this.tableStatus()) === "ACTIVE") return;
      await sleep(1_000);
    }
    throw new Error(`table "${this.tableName}" did not become ACTIVE within 60 s`);
  }

  /** The table's status, or `undefined` when it does not exist. */
  private async tableStatus(): Promise<string | undefined> {
    try {
      const described = await this.client.send(
        new DescribeTableCommand({ TableName: this.tableName }),
      );
      return described.Table?.TableStatus ?? "UNKNOWN";
    } catch (error) {
      if (error instanceof Error && error.name === "ResourceNotFoundException") return undefined;
      throw error;
    }
  }
}
