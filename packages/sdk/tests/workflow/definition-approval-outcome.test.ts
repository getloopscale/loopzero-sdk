import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { __resetSnapshotStoresForTests } from "../../src/internal/workflow/snapshot-store.js";
import {
  Workflow,
  type WorkflowDefinition,
  WorkflowResumePayloadError,
  WorkflowSet,
  workflowAsTool,
  workflowResumeTool,
} from "../../src/workflow.js";

/**
 * A refused approval must stay distinguishable from an approved one in the run itself, in the
 * resume tool's result and through `WorkflowSet`. Before the fix, an approval as the last step
 * completed with the same output either way.
 */
describe("approval outcome of a definition-compiled workflow", () => {
  afterEach(() => __resetSnapshotStoresForTests());

  const lastStepApproval: WorkflowDefinition = {
    name: "publish",
    steps: [
      { id: "draft", prompt: "Draft" },
      { id: "review", approve: true, decision: "approved" },
    ],
  };

  const compile = (definition: WorkflowDefinition = lastStepApproval) =>
    Workflow.fromDefinition(definition, {
      generate: (prompt) => `out:${prompt}`,
      persistence: { backend: "memory" },
    });

  async function suspendedRun(workflow = compile()) {
    const run = await workflow.run("in");
    expect(run.status).toBe("suspended");
    return { workflow, runId: run.id };
  }

  it("records a refusal on the run so it differs from an approval", async () => {
    const refused = await suspendedRun();
    const refusedRun = await Workflow.resume({
      workflow: refused.workflow,
      runId: refused.runId,
      payload: { approved: false },
    });
    const approved = await suspendedRun();
    const approvedRun = await Workflow.resume({
      workflow: approved.workflow,
      runId: approved.runId,
      payload: { approved: true },
    });

    expect(refusedRun.approval).toEqual({ stepId: "review", approved: false });
    expect(approvedRun.approval).toEqual({ stepId: "review", approved: true });
  });

  it("keeps each decision as the completed result of its approval step", async () => {
    const { workflow, runId } = await suspendedRun();
    const run = await Workflow.resume({ workflow, runId, payload: { approved: false } });
    const decision = run.stepResults.find((r) => r.stepId === "review");
    expect(decision).toMatchObject({
      kind: "suspend",
      status: "completed",
      output: { approved: false },
    });
  });

  it("reports a refusal from the resume tool instead of the held value", async () => {
    const workflow = compile();
    const start = workflowAsTool(workflow, {
      name: "publish",
      description: "Publishes after review",
      inputSchema: z.string(),
      reportSuspended: true,
    });
    const report = JSON.parse((await start.handler("in" as never)) as string);
    const resume = workflowResumeTool(workflow, {
      name: "publish_resume",
      description: "Resume",
    });
    const refused = JSON.parse(
      (await resume.handler({ runId: report.runId, payload: { approved: false } })) as string,
    );
    expect(refused).toEqual({
      status: "refused",
      runId: report.runId,
      stepId: "review",
      output: "out:Draft",
    });
  });

  it("returns the output unchanged from the resume tool when approved", async () => {
    const { workflow, runId } = await suspendedRun();
    const resume = workflowResumeTool(workflow, { name: "publish_resume", description: "Resume" });
    expect(await resume.handler({ runId, payload: { approved: true } })).toBe("out:Draft");
  });

  it("carries the decision through WorkflowSet.resume", async () => {
    const { workflow, runId } = await suspendedRun();
    const set = WorkflowSet.of([workflow as never]);
    const { run } = await set.resume(runId, { approved: false });
    expect(run.approval).toEqual({ stepId: "review", approved: false });
  });

  it("rejects a decision payload with a typed error naming the run and step", async () => {
    const { workflow, runId } = await suspendedRun();
    const err = await Workflow.resume({ workflow, runId, payload: { approved: "yes" } }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(WorkflowResumePayloadError);
    expect(err).toMatchObject({ runId, stepId: "review", code: "workflow_resume_payload_invalid" });
    // The snapshot survives a refused payload, so a corrected decision still resumes the run.
    const run = await Workflow.resume({ workflow, runId, payload: { approved: true } });
    expect(run.status).toBe("completed");
  });

  it("applies approvalDecision to approval steps that do not set one", async () => {
    const workflow = Workflow.fromDefinition(
      {
        name: "plain",
        steps: [
          { id: "draft", prompt: "Draft" },
          { id: "ok", approve: true },
        ],
      },
      {
        generate: (prompt) => `out:${prompt}`,
        persistence: { backend: "memory" },
        approvalDecision: "approved",
      },
    );
    const { runId } = await suspendedRun(workflow);
    const run = await Workflow.resume({ workflow, runId, payload: { approved: false } });
    expect(run.approval).toEqual({ stepId: "ok", approved: false });
    expect(run.output).toBe("out:Draft");
  });
});
