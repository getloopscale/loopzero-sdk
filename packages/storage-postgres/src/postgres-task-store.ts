import {
  InvalidTaskIdError,
  isValidTaskId,
  type TaskFilter,
  type TaskHandle,
  type TaskStore,
} from "loopzero-sdk";

import { TASK_TRACK } from "./internal/family-tracks.js";
import { type PostgresConnectionOptions, PostgresStoreBase } from "./internal/store-base.js";

/**
 * Options for {@link PostgresTaskStore}. Give exactly one of `connectionString` and `pool`.
 *
 * @public
 */
export type PostgresTaskStoreOptions = PostgresConnectionOptions;

const DEFAULT_LIST_LIMIT = 100;

function assertTaskId(id: string): void {
  if (!isValidTaskId(id, true)) {
    throw new InvalidTaskIdError(`store rejects invalid task id: ${id}`, id);
  }
}

/** When a handle reached its terminal state, or `null` while it is still queued or running. */
function terminalAt(h: TaskHandle): number | null {
  if (h.state === "finished") return h.finishedAt ?? null;
  if (h.state === "error") return h.erroredAt ?? null;
  if (h.state === "cancelled") return h.cancelledAt ?? null;
  return null;
}

function asArray<T>(value: T | readonly T[] | undefined): readonly T[] | null {
  if (value === undefined) return null;
  return Array.isArray(value) ? (value as readonly T[]) : [value as T];
}

/**
 * A `TaskStore` over PostgreSQL, so the task registry of several processes shares one view of
 * their tasks. Pass it as `Task.configure({ customStore })`.
 *
 * Same contract as the SDK's stores: an invalid id throws `InvalidTaskIdError` before any query, a
 * missing id reads as `undefined` or `false`, and `insert` replaces a handle with the same id.
 * `list` returns newest first, like `JsonFileTaskStore`, so the oldest `submittedAt` of a page is
 * the next page's `submittedBefore`. `update` runs `mutate` inside a transaction holding the row
 * lock, so two processes updating one task never lose a write.
 *
 * @public
 */
export class PostgresTaskStore extends PostgresStoreBase implements TaskStore {
  constructor(options: PostgresTaskStoreOptions) {
    super("PostgresTaskStore", options, [TASK_TRACK]);
  }

  private rowValues(h: TaskHandle): unknown[] {
    return [h.id, h.kind, h.state, h.submittedAt, terminalAt(h), JSON.stringify(h)];
  }

  async insert(handle: TaskHandle): Promise<void> {
    assertTaskId(handle.id);
    await this.query(
      "writeTask",
      `INSERT INTO ${this.quotedSchema}.tasks (task_id, kind, state, submitted_at, terminal_at, handle) ` +
        "VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (task_id) DO UPDATE SET kind = EXCLUDED.kind, " +
        "state = EXCLUDED.state, submitted_at = EXCLUDED.submitted_at, " +
        "terminal_at = EXCLUDED.terminal_at, handle = EXCLUDED.handle",
      this.rowValues(handle),
    );
  }

  async update(id: string, mutate: (h: TaskHandle) => TaskHandle): Promise<TaskHandle | undefined> {
    assertTaskId(id);
    return this.transaction("writeTask", async (client) => {
      const { rows } = await client.query(
        `SELECT handle FROM ${this.quotedSchema}.tasks WHERE task_id = $1 FOR UPDATE`,
        [id],
      );
      const current = (rows as Array<{ handle: string }>)[0];
      if (current === undefined) return undefined;
      const next = mutate(JSON.parse(current.handle) as TaskHandle);
      const [, kind, state, submittedAt, terminal, handle] = this.rowValues(next);
      await client.query(
        `UPDATE ${this.quotedSchema}.tasks SET kind = $2, state = $3, submitted_at = $4, terminal_at = $5, handle = $6 WHERE task_id = $1`,
        [id, kind, state, submittedAt, terminal, handle],
      );
      return next;
    });
  }

  async get(id: string): Promise<TaskHandle | undefined> {
    assertTaskId(id);
    const rows = await this.query<{ handle: string }>(
      "readTask",
      `SELECT handle FROM ${this.quotedSchema}.tasks WHERE task_id = $1`,
      [id],
    );
    const row = rows[0];
    return row === undefined ? undefined : (JSON.parse(row.handle) as TaskHandle);
  }

  async list(filter: TaskFilter): Promise<TaskHandle[]> {
    const rows = await this.query<{ handle: string }>(
      "readTask",
      `SELECT handle FROM ${this.quotedSchema}.tasks WHERE ($1::text[] IS NULL OR state = ANY($1)) ` +
        "AND ($2::text[] IS NULL OR kind = ANY($2)) AND ($3::bigint IS NULL OR submitted_at > $3) " +
        "AND ($4::bigint IS NULL OR submitted_at < $4) ORDER BY submitted_at DESC, task_id LIMIT $5",
      [
        asArray(filter.state),
        asArray(filter.kind),
        filter.submittedAfter ?? null,
        filter.submittedBefore ?? null,
        filter.limit ?? DEFAULT_LIST_LIMIT,
      ],
    );
    return rows.map((r) => JSON.parse(r.handle) as TaskHandle);
  }

  async delete(id: string): Promise<boolean> {
    assertTaskId(id);
    const rows = await this.query<{ task_id: string }>(
      "writeTask",
      `DELETE FROM ${this.quotedSchema}.tasks WHERE task_id = $1 RETURNING task_id`,
      [id],
    );
    return rows.length > 0;
  }

  async evictTerminalOlderThan(epochMs: number): Promise<number> {
    const rows = await this.query<{ task_id: string }>(
      "writeTask",
      `DELETE FROM ${this.quotedSchema}.tasks WHERE terminal_at IS NOT NULL AND terminal_at < $1 RETURNING task_id`,
      [epochMs],
    );
    return rows.length;
  }
}
