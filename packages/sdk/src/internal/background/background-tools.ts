/**
 * The tool side of background jobs (getloopscale/loopzero-sdk#215): the wrapper that turns a
 * `background` tool's call into a job, and the three tools the model reads and cancels jobs with.
 *
 * Internal module, not part of the public API.
 */

import { ConfigurationError } from "../../errors.js";
import type { AgentDefinition, AgentOptions, CustomTool } from "../../types/agent.js";
import type { BackgroundJobRecord } from "../../types/background-jobs.js";
import { type BackgroundJobs, DEFAULT_HEARTBEAT_MS, DEFAULT_STALE_MS } from "./background-jobs.js";

export const BACKGROUND_JOB_TOOL_NAMES = [
  "background_jobs",
  "background_job_result",
  "background_job_cancel",
] as const;

/**
 * @throws ConfigurationError `background_tool_ends_run` for a tool that is both `background` and
 *   `endsRun`, and `background_tool_name_taken` for a custom tool named like a job tool while a
 *   background tool or subagent is declared.
 */
export function validateBackgroundTools(
  tools: readonly CustomTool[] | undefined,
  agents: Record<string, AgentDefinition> | undefined,
): void {
  for (const tool of tools ?? []) {
    if (tool.background === true && tool.endsRun === true) {
      throw new ConfigurationError(
        `tool "${tool.name}" is both background and endsRun: a background call returns before the tool runs, so it cannot end the run`,
        { code: "background_tool_ends_run" },
      );
    }
  }
  if (!hasBackgroundWork(tools, agents)) return;
  const taken = (tools ?? []).find((t) =>
    (BACKGROUND_JOB_TOOL_NAMES as readonly string[]).includes(t.name),
  );
  if (taken !== undefined) {
    throw new ConfigurationError(
      `a custom tool is named "${taken.name}", which background jobs declare; rename it`,
      { code: "background_tool_name_taken" },
    );
  }
}

function isPositiveInteger(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

/**
 * @throws ConfigurationError `invalid_background_jobs` when `heartbeatMs` or `staleMs` is not a
 *   positive integer, or `staleMs` is not larger than `heartbeatMs` (a live job would read as dead).
 */
export function validateBackgroundJobsOptions(options: AgentOptions["backgroundJobs"]): void {
  if (options === undefined) return;
  for (const key of ["heartbeatMs", "staleMs"] as const) {
    const value = options[key];
    if (value !== undefined && !isPositiveInteger(value)) {
      throw new ConfigurationError(
        `backgroundJobs.${key} must be a positive integer of milliseconds, got ${String(value)}`,
        { code: "invalid_background_jobs" },
      );
    }
  }
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS;
  if (staleMs <= heartbeatMs) {
    throw new ConfigurationError(
      `backgroundJobs.staleMs (${staleMs}) must be larger than heartbeatMs (${heartbeatMs}), or a running job reads as dead`,
      { code: "invalid_background_jobs" },
    );
  }
}

export function hasBackgroundWork(
  tools: readonly CustomTool[] | undefined,
  agents: Record<string, AgentDefinition> | undefined,
): boolean {
  return (
    (tools ?? []).some((t) => t.background === true) ||
    Object.values(agents ?? {}).some((a) => a.background === true)
  );
}

/** The tool as the model calls it: the call records a job and returns its id at once. */
export function runInBackground(tool: CustomTool, jobs: BackgroundJobs): CustomTool {
  return {
    ...tool,
    handler: async (input, ctx) => {
      const jobId = await jobs.start(tool.name, ctx?.toolCallId ?? "unknown", (signal) =>
        Promise.resolve(tool.handler(input, ctx !== undefined ? { ...ctx, signal } : { signal })),
      );
      return `Started background job ${jobId} for ${tool.name}. It runs on its own; its result arrives in a later message starting with "[background job ${jobId}". Check it with background_job_result or stop it with background_job_cancel.`;
    },
  };
}

function describe(record: BackgroundJobRecord): string {
  const ended =
    record.endedAt !== undefined ? `, ended ${new Date(record.endedAt).toISOString()}` : "";
  return `${record.jobId}: ${record.toolName} (call ${record.toolUseId}), ${record.state}, started ${new Date(record.startedAt).toISOString()}${ended}`;
}

function readJobId(input: Record<string, unknown>, tool: string): string {
  const { jobId } = input;
  if (typeof jobId !== "string" || jobId.length === 0) {
    throw new ConfigurationError(`${tool}: jobId must be a job id such as "job-0123abcd"`, {
      code: "background_job_id_invalid",
    });
  }
  return jobId;
}

const JOB_ID_SCHEMA: Record<string, unknown> = {
  type: "object",
  required: ["jobId"],
  properties: { jobId: { type: "string", description: "The job id, e.g. job-0123abcd." } },
};

/** `background_jobs`, `background_job_result` and `background_job_cancel` over `jobs`. */
export function backgroundJobTools(jobs: BackgroundJobs): CustomTool[] {
  return [
    {
      name: "background_jobs",
      description: "List this conversation's background jobs: their ids, tools and states.",
      inputSchema: { type: "object", properties: {} },
      handler: async () => {
        const records = await jobs.list();
        return records.length === 0 ? "No background jobs." : records.map(describe).join("\n");
      },
    },
    {
      name: "background_job_result",
      description: "Read one background job: its state, and its result or error once it has ended.",
      inputSchema: JOB_ID_SCHEMA,
      handler: async (input) => {
        const jobId = readJobId(input, "background_job_result");
        const record = await jobs.get(jobId);
        if (record === undefined) return `No background job ${jobId}.`;
        if (record.state === "finished")
          return `${describe(record)}\nResult:\n${record.result ?? ""}`;
        if (record.error !== undefined) {
          return `${describe(record)}\n${record.error.code}: ${record.error.message}`;
        }
        return describe(record);
      },
    },
    {
      name: "background_job_cancel",
      description: "Stop a background job that is still running.",
      inputSchema: JOB_ID_SCHEMA,
      handler: (input) =>
        jobs.cancel(readJobId(input, "background_job_cancel"), "cancelled by the agent"),
    },
  ];
}
