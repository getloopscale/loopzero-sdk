/**
 * The two built-in background job stores (getloopscale/loopzero-sdk#215): one JSON file per job, and
 * a map for tests.
 *
 * Internal module; the two factories are exported from the package root.
 */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { LoopZeroAgentError } from "../../errors.js";
import type { BackgroundJobRecord, BackgroundJobStore } from "../../types/background-jobs.js";
import { atomicWriteText } from "../persistence/atomic-write.js";
import { encodeProjectDir } from "../persistence/paths.js";

/** A job file that exists and does not parse as a record. */
export class BackgroundJobStoreError extends LoopZeroAgentError {
  override readonly name = "BackgroundJobStoreError";
  override readonly code = "background_job_store_corrupt" as const;
  constructor(path: string, cause: unknown) {
    super(`background job record ${path} is not valid JSON: ${String(cause)}`, {
      cause,
      code: "background_job_store_corrupt",
      isRetryable: false,
    });
  }
}

function byStart(a: BackgroundJobRecord, b: BackgroundJobRecord): number {
  return a.startedAt - b.startedAt;
}

/** @public */
export function createInMemoryBackgroundJobStore(): BackgroundJobStore {
  const records = new Map<string, BackgroundJobRecord>();
  const key = (agentId: string, jobId: string): string => `${agentId}\u0000${jobId}`;
  return {
    async put(record) {
      records.set(key(record.agentId, record.jobId), record);
    },
    async get(agentId, jobId) {
      return records.get(key(agentId, jobId));
    },
    async list(agentId) {
      return [...records.values()].filter((r) => r.agentId === agentId).sort(byStart);
    },
    async listAll() {
      return [...records.values()].sort(byStart);
    },
  };
}

function isMissing(err: unknown): boolean {
  return (err as NodeJS.ErrnoException)?.code === "ENOENT";
}

async function readRecord(path: string): Promise<BackgroundJobRecord | undefined> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    if (isMissing(err)) return undefined;
    throw err;
  }
  try {
    return JSON.parse(text) as BackgroundJobRecord;
  } catch (cause) {
    throw new BackgroundJobStoreError(path, cause);
  }
}

async function namesIn(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch (err) {
    if (isMissing(err)) return [];
    throw err;
  }
}

/**
 * One JSON file per job, `<dir>/<agent>/<jobId>.json`, replaced atomically on every write so a
 * reader never sees half a record.
 *
 * @public
 */
export function createFileBackgroundJobStore(dir: string): BackgroundJobStore {
  const agentDir = (agentId: string): string => join(dir, encodeProjectDir(agentId));
  const fileOf = (agentId: string, jobId: string): string =>
    join(agentDir(agentId), `${encodeProjectDir(jobId)}.json`);
  const listDir = async (path: string): Promise<BackgroundJobRecord[]> => {
    const out: BackgroundJobRecord[] = [];
    for (const name of await namesIn(path)) {
      if (!name.endsWith(".json")) continue;
      const record = await readRecord(join(path, name));
      if (record !== undefined) out.push(record);
    }
    return out.sort(byStart);
  };
  return {
    async put(record) {
      await atomicWriteText(fileOf(record.agentId, record.jobId), JSON.stringify(record));
    },
    // The directory and file names are encoded, so two ids can share one; the record's own ids decide.
    async get(agentId, jobId) {
      const record = await readRecord(fileOf(agentId, jobId));
      return record?.agentId === agentId && record.jobId === jobId ? record : undefined;
    },
    async list(agentId) {
      return (await listDir(agentDir(agentId))).filter((r) => r.agentId === agentId);
    },
    async listAll() {
      const out: BackgroundJobRecord[] = [];
      for (const name of await namesIn(dir)) out.push(...(await listDir(join(dir, name))));
      return out.sort(byStart);
    },
  };
}
