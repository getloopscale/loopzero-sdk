/**
 * What a local agent needs to own background jobs (getloopscale/loopzero-sdk#215): the job manager
 * built from `AgentOptions.backgroundJobs`, the delivery of a notification as a follow-up turn, and
 * the `SendOptions.untilIdle` wrapper of a run.
 *
 * Internal module, not part of the public API.
 */

import { join } from "node:path";

import { LoopZeroAgentError } from "../../errors.js";
import type { AgentOptions } from "../../types/agent.js";
import type { Run, SendOptions } from "../../types/run.js";
import type { SessionRecord } from "../../types/session-record.js";
import type { SessionStore } from "../../types/session-store.js";
import { stateRoot } from "../persistence/paths.js";
import { BackgroundJobs, DEFAULT_HEARTBEAT_MS, DEFAULT_STALE_MS } from "./background-jobs.js";
import { createFileBackgroundJobStore } from "./job-stores.js";

/** A notification turn that ended without a reply: its job stays undelivered for the next settle. */
export class BackgroundJobDeliveryError extends LoopZeroAgentError {
  override readonly name = "BackgroundJobDeliveryError";
  override readonly code = "background_job_delivery_failed" as const;
  constructor(jobId: string, status: string, cause?: unknown) {
    const reason = describeCause(cause);
    super(`the notification turn of background job ${jobId} ended ${status}${reason}`, {
      code: "background_job_delivery_failed",
      isRetryable: true,
      ...(cause !== undefined ? { cause } : {}),
    });
  }
}

/** `: <code>: <message>` of a run error or a thrown one, or nothing when there is none. */
function describeCause(cause: unknown): string {
  if (cause === undefined || cause === null) return "";
  const { code, message } = cause as { code?: unknown; message?: unknown };
  const text = typeof message === "string" ? message : JSON.stringify(cause);
  return code !== undefined ? `: ${String(code)}: ${text}` : `: ${text}`;
}

const MARKER = /^\[background job (job-[0-9a-f]+) /;

function firstText(record: SessionRecord): string {
  const content = record.message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const block = content.find((b) => b.type === "text") as { text?: unknown } | undefined;
  return typeof block?.text === "string" ? block.text : "";
}

/** The jobs whose notification the transcript holds, by origin or by the message's first line. */
export function notifiedJobIdsIn(records: readonly SessionRecord[]): Set<string> {
  const ids = new Set<string>();
  for (const record of records) {
    if (record.type !== "user") continue;
    if (record.origin?.kind === "task-notification" && record.origin.taskId !== undefined) {
      ids.add(record.origin.taskId);
      continue;
    }
    const match = MARKER.exec(firstText(record));
    if (match?.[1] !== undefined) ids.add(match[1]);
  }
  return ids;
}

export function createAgentBackgroundJobs(agent: {
  readonly agentId: string;
  readonly options: AgentOptions;
  readonly workspaceCwd: string;
  readonly sessionStore: SessionStore;
  send(text: string, options: SendOptions): Promise<Run>;
}): BackgroundJobs {
  const settings = agent.options.backgroundJobs;
  return new BackgroundJobs({
    agentId: agent.agentId,
    store:
      settings?.store ??
      createFileBackgroundJobStore(join(stateRoot(agent.workspaceCwd), "background-jobs")),
    heartbeatMs: settings?.heartbeatMs ?? DEFAULT_HEARTBEAT_MS,
    staleMs: settings?.staleMs ?? DEFAULT_STALE_MS,
    async deliver(text, jobId) {
      const run = await agent.send(text, {
        queueMode: "followup",
        origin: { kind: "task-notification", taskId: jobId },
      });
      let result: Awaited<ReturnType<Run["wait"]>>;
      try {
        result = await run.wait();
      } catch (cause) {
        throw new BackgroundJobDeliveryError(jobId, "with an error", cause);
      }
      if (result.status !== "finished") {
        throw new BackgroundJobDeliveryError(jobId, result.status, result.error);
      }
    },
    async notifiedJobIds() {
      return notifiedJobIdsIn(await agent.sessionStore.readRecords(agent.agentId));
    },
  });
}

/** `run` whose `wait()` also waits for the agent's background jobs and their follow-up turns. */
export function waitUntilIdle(run: Run, jobs: BackgroundJobs): Run {
  return new Proxy(run, {
    get(target, property, receiver) {
      if (property === "wait") {
        return async () => {
          const result = await target.wait();
          await jobs.idle();
          return result;
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
