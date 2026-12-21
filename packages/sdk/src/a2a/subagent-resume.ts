/**
 * The schemas a subagent call's pause and resume are checked with. A leaf module, so the send path
 * can check a subagent's `resumeData` without importing the subagent runtime.
 */

import { z } from "zod";
import type { CustomTool } from "../types/agent.js";

/** The `kind` of every payload a subagent call suspends with. */
export const SUBAGENT_SUSPENSION_KIND = "subagent_deferred_tool_calls";

/** A subagent call's `resumeData`: one decision per call its child waits on. */
export const subAgentResumeDataSchema = z.object({
  toolDecisions: z
    .array(
      z.object({
        toolUseId: z.string(),
        behavior: z.enum(["allow", "deny"]),
        message: z.string().optional(),
        resumeData: z.unknown().optional(),
      }),
    )
    .min(1),
});

/** The part of a subagent's suspension payload the resume reads: the child session to reopen. */
export const suspendedChildSchema = z.object({
  kind: z.literal(SUBAGENT_SUSPENSION_KIND),
  childSessionId: z.string().min(1),
  maxSteps: z.number().int().positive().optional(),
});

/**
 * The `resumeSchema` of one subagent tool: {@link subAgentResumeDataSchema}, plus the tools its child
 * runs with, so a resume can check the child's own `resumeData` against the child tool's schema at
 * the parent's send. The tools ride the schema, a public field every layer that keeps a tool keeps,
 * and not the tool object.
 */
export interface SubAgentResumeSchema {
  readonly "~standard": (typeof subAgentResumeDataSchema)["~standard"];
  readonly childTools: readonly CustomTool[];
}

export function subAgentResumeSchemaFor(childTools: readonly CustomTool[]): SubAgentResumeSchema {
  return { "~standard": subAgentResumeDataSchema["~standard"], childTools };
}

/** The child tools a subagent tool's `resumeSchema` carries, or `undefined` for any other schema. */
export function childToolsOfSchema(schema: unknown): readonly CustomTool[] | undefined {
  const tools = (schema as { childTools?: unknown } | undefined)?.childTools;
  return Array.isArray(tools) ? (tools as readonly CustomTool[]) : undefined;
}
