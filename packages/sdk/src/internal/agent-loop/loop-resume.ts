import type { ConversationStep } from "../../types/conversation.js";
import type { DeferredToolCall, ToolCallDecision } from "../../types/run.js";
import { emitRunEvent } from "../emit-run-event.js";
import type { LlmContentPart, LlmToolCallPart } from "../llm/types.js";
import { safeCall } from "../runtime/system-prompt/safe-call.js";
import type { LoopContext } from "./loop-context-init.js";
import { guardAndTransformToolResults, projectToolContextMessages } from "./loop-tool-steps.js";
import { dispatchTools } from "./tool-dispatch.js";
import type { AgentLoopInputs, ResumingCall } from "./types.js";

/**
 * Answer the tool calls a previous run deferred, before the model's next turn.
 *
 * An `allow` decision dispatches the stored call through the normal path, so the permission plugin,
 * the floors and every other `pre_tool_call` hook run again on the stored input (the approval only
 * answers an `ask`). A `deny` decision writes an error result and runs nothing. The results join the
 * history as the user turn that follows the unanswered `tool_use` blocks.
 *
 * A resumed tool that suspends again (`ctx.suspend`) pauses the run once more: its call stays
 * unanswered, the run ends `deferred` with the new payload, and the next resume answers it. This is
 * how a subagent whose child needs a second approval asks for it. A call a gate defers again still
 * gets an error result, since the approval it was given should have answered that gate.
 *
 * @returns `true` when the run paused again and must not start a model turn.
 */
export async function applyResume(inputs: AgentLoopInputs, ctx: LoopContext): Promise<boolean> {
  const resume = inputs.resume;
  if (resume === undefined) return false;
  await inputs.turnCheckpoint?.decided(resume.decisions);
  const decisions = new Map(resume.decisions.map((d) => [d.toolUseId, d]));
  for (const call of resume.calls) {
    emitRunEvent(inputs.runEventSink, {
      type: "tool_resumed",
      toolName: call.toolName,
      toolUseId: call.toolUseId,
      behavior: decisions.get(call.toolUseId)?.behavior === "allow" ? "allow" : "deny",
      suspended: call.suspended !== undefined,
    });
  }
  const calls = resume.calls.map(toToolCall);
  const allowed = calls.filter((c) => decisions.get(c.id)?.behavior === "allow");
  const deferredAgain: DeferredToolCall[] = [];
  const ran =
    allowed.length === 0
      ? []
      : await dispatchTools(
          {
            ...inputs,
            messages: projectToolContextMessages(ctx.messages),
            resumingCalls: resumingCalls(resume.calls, decisions),
          },
          ctx.tools,
          allowed,
          ctx.events,
          ctx.sendSpan,
          deferredAgain,
        );
  const suspendedAgain = deferredAgain.filter((d) => d.suspended !== undefined);
  const paused = new Set(suspendedAgain.map((d) => d.toolUseId));
  const answered = calls.filter((call) => !paused.has(call.id));
  const raw: LlmContentPart[] = answered.map((call) => {
    const decision = decisions.get(call.id);
    if (decision?.behavior !== "allow") {
      return errorResult(call.id, decision?.message ?? `denied: ${call.name}`);
    }
    const result = ran[allowed.indexOf(call)] as LlmContentPart;
    return deferredAgain.some((d) => d.toolUseId === call.id)
      ? errorResult(call.id, `${call.name} was deferred again by a gate after its approval`)
      : result;
  });
  if (answered.length > 0) {
    const results = await guardAndTransformToolResults(
      inputs,
      raw,
      { agentId: inputs.agentId, runId: inputs.runId },
      answered,
      ctx.tools,
    );
    appendResults(ctx, results);
    await recordResultSteps(inputs, ctx, answered, results);
    await inputs.turnCheckpoint?.stepDone(ctx.conversation);
  }
  if (suspendedAgain.length === 0) return false;
  ctx.deferredToolCalls = suspendedAgain;
  ctx.finalStatus = "deferred";
  return true;
}

/** What each allowed call's tool receives on this resume. */
function resumingCalls(
  calls: readonly DeferredToolCall[],
  decisions: ReadonlyMap<string, ToolCallDecision>,
): ReadonlyMap<string, ResumingCall> {
  const out = new Map<string, ResumingCall>();
  for (const call of calls) {
    const decision = decisions.get(call.toolUseId);
    if (decision?.behavior !== "allow") continue;
    out.set(call.toolUseId, {
      ...(decision.resumeData !== undefined ? { resumeData: decision.resumeData } : {}),
      ...(call.suspended !== undefined ? { suspendedPayload: call.suspended.payload } : {}),
    });
  }
  return out;
}

function toToolCall(call: DeferredToolCall): LlmToolCallPart {
  return { type: "tool_use", id: call.toolUseId, name: call.toolName, input: call.input };
}

function errorResult(toolUseId: string, content: string): LlmContentPart {
  return { type: "tool_result", toolUseId, content, isError: true };
}

/** Join the stored siblings' results when the history ends on them (one user turn), else add a turn. */
function appendResults(ctx: LoopContext, results: LlmContentPart[]): void {
  const last = ctx.messages[ctx.messages.length - 1];
  if (last?.role === "user" && last.content.every((p) => p.type === "tool_result")) {
    ctx.messages[ctx.messages.length - 1] = {
      role: "user",
      content: [...last.content, ...results],
    };
    return;
  }
  ctx.messages.push({ role: "user", content: results });
}

/** Only `toolResult` steps: the `toolCall` steps are already in the stored transcript. */
async function recordResultSteps(
  inputs: AgentLoopInputs,
  ctx: LoopContext,
  calls: readonly LlmToolCallPart[],
  results: readonly LlmContentPart[],
): Promise<void> {
  const steps: ConversationStep[] = [];
  for (const [i, call] of calls.entries()) {
    const result = results[i];
    if (result?.type !== "tool_result") continue;
    steps.push({
      type: "toolResult",
      message: {
        callId: result.toolUseId,
        name: call.name,
        result:
          typeof result.content === "string" ? result.content : JSON.stringify(result.content),
        isError: result.isError === true,
      },
    });
  }
  ctx.conversation.push({ type: "agentConversationTurn", turn: { steps } });
  const cb = inputs.onStep;
  if (cb === undefined) return;
  for (const step of steps) await safeCall(() => cb({ step }), undefined, "SendOptions.onStep");
}
