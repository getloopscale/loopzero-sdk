import type { RunUsageRecord, UsageRecordStore } from "loopzero-sdk";

import { USAGE_TRACK } from "./internal/family-tracks.js";
import { type PostgresConnectionOptions, PostgresStoreBase } from "./internal/store-base.js";

/**
 * Options for {@link PostgresUsageStore}. Give exactly one of `connectionString` and `pool`.
 *
 * @public
 */
export type PostgresUsageStoreOptions = PostgresConnectionOptions;

/**
 * Which records a read covers. Every field narrows; none means every record.
 *
 * @public
 */
export interface UsageQuery {
  readonly agentId?: string;
  /** Inclusive lower bound on `recordedAt`. */
  readonly from?: Date;
  /** Exclusive upper bound on `recordedAt`. */
  readonly to?: Date;
}

/**
 * Totals over the records a {@link UsageQuery} selects.
 *
 * @public
 */
export interface UsageSummary {
  readonly runs: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  /** Sum of the records that carried a USD amount; runs the SDK could not price add nothing. */
  readonly costUsd: number;
  /** How many of `runs` had no USD amount, so a reader knows `costUsd` is a floor. */
  readonly unpricedRuns: number;
}

const FILTER =
  "($1::text IS NULL OR agent_id = $1) AND ($2::timestamptz IS NULL OR recorded_at >= $2) AND ($3::timestamptz IS NULL OR recorded_at < $3)";

function filterParams(query: UsageQuery): [string | null, string | null, string | null] {
  return [
    query.agentId ?? null,
    query.from?.toISOString() ?? null,
    query.to?.toISOString() ?? null,
  ];
}

/**
 * A `UsageRecordStore` over PostgreSQL. Pass it as `local.usageStore` and every run that reported
 * usage becomes one row; read them back with {@link PostgresUsageStore.list} and
 * {@link PostgresUsageStore.summarize}.
 *
 * An append is idempotent per `runId`: a retried append keeps the first record. A read returns each
 * record exactly as appended (stored as text beside the columns used to aggregate). A call that
 * cannot reach the database rejects with `PostgresStorageError`.
 *
 * @public
 */
export class PostgresUsageStore extends PostgresStoreBase implements UsageRecordStore {
  constructor(options: PostgresUsageStoreOptions) {
    super("PostgresUsageStore", options, [USAGE_TRACK]);
  }

  async appendUsage(record: RunUsageRecord): Promise<void> {
    await this.query(
      "appendUsage",
      `INSERT INTO ${this.quotedSchema}.usage_records (run_id, agent_id, model, status, recorded_at, input_tokens, output_tokens, total_tokens, cost_usd, record) ` +
        "VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (run_id) DO NOTHING",
      [
        record.runId,
        record.agentId,
        record.model,
        record.status,
        record.recordedAt,
        record.usage.inputTokens,
        record.usage.outputTokens,
        record.usage.totalTokens,
        record.cost?.amountUsd ?? null,
        JSON.stringify(record),
      ],
      record.agentId,
    );
  }

  /** The records `query` selects, oldest first, at most `limit` (default 1000). */
  async list(query: UsageQuery = {}, limit = 1000): Promise<RunUsageRecord[]> {
    const rows = await this.query<{ record: string }>(
      "readUsage",
      `SELECT record FROM ${this.quotedSchema}.usage_records WHERE ${FILTER} ORDER BY recorded_at, seq LIMIT $4`,
      [...filterParams(query), limit],
      query.agentId,
    );
    return rows.map((r) => JSON.parse(r.record) as RunUsageRecord);
  }

  /** Totals over the records `query` selects, computed in the database. */
  async summarize(query: UsageQuery = {}): Promise<UsageSummary> {
    const [row] = await this.query<Record<keyof UsageSummary, string | number | null>>(
      "readUsage",
      'SELECT count(*) AS runs, COALESCE(sum(input_tokens), 0) AS "inputTokens", ' +
        'COALESCE(sum(output_tokens), 0) AS "outputTokens", COALESCE(sum(total_tokens), 0) AS "totalTokens", ' +
        'COALESCE(sum(cost_usd), 0)::float8 AS "costUsd", count(*) FILTER (WHERE cost_usd IS NULL) AS "unpricedRuns" ' +
        `FROM ${this.quotedSchema}.usage_records WHERE ${FILTER}`,
      filterParams(query),
      query.agentId,
    );
    return {
      runs: Number(row?.runs ?? 0),
      inputTokens: Number(row?.inputTokens ?? 0),
      outputTokens: Number(row?.outputTokens ?? 0),
      totalTokens: Number(row?.totalTokens ?? 0),
      costUsd: Number(row?.costUsd ?? 0),
      unpricedRuns: Number(row?.unpricedRuns ?? 0),
    };
  }
}
