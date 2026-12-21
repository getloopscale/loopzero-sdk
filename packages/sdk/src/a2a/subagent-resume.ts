/**
 * The schemas a subagent call's pause and resume are checked with. A leaf module, so the send path
 * can check a subagent's `resumeData` without importing the subagent runtime.
 */

import { z } from "zod";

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
