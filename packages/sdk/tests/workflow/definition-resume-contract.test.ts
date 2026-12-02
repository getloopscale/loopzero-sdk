import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { z } from "zod";
import { __resetSnapshotStoresForTests } from "../../src/internal/workflow/snapshot-store.js";
import type { StepContext, WorkflowDefinition } from "../../src/workflow.js";
import { fn, Workflow } from "../../src/workflow.js";
import { removeTempDirRobust } from "../helpers/temp-workspace.js";

/**
 * The resume contract of `Workflow.fromDefinition`: a suspended snapshot resumes on a workflow
 * compiled from the same definition when the snapshot's workflow name matches and its
 * `currentStepId` is an approval step of the definition. Nothing else of the writer matters.
 *
 * The writer below is an app that compiled the same file format by hand before
 * `fromDefinition` covered it: after each approval it appended a `<id>--decision` step, and a
 * `finish` step at the end, and its prompt steps returned `{ result }` objects. Those extra ids
 * never reach a suspended snapshot, which is why the SDK accepts these runs without an alias.
 */
const definition: WorkflowDefinition = {
  name: "summary",
  steps: [
    { id: "summarize", prompt: "Summarize" },
    { id: "check", approve: true },
    { id: "polish", prompt: "Polish" },
  ],
};

const Approval = z.object({ approved: z.boolean() });

function handCompiledWriter(dir: string) {
  let builder = Workflow.create({ name: definition.name, persistence: { backend: "json", dir } });
  builder = builder.then(fn("summarize", () => ({ result: "summary" })));
  builder = builder.suspend({ id: "check", payloadSchema: Approval });
  builder = builder.then(
    fn("check--decision", (input: unknown, ctx: StepContext) => {
      ctx.setState({ approved: Approval.parse(input).approved });
      return { result: "summary" };
    }),
  );
  builder = builder.then(fn("polish", () => ({ result: "polished" })));
  builder = builder.then(fn("finish", (input: unknown) => input));
  return builder.commit();
}

async function stateDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "wfcontract-"));
  onTestFinished(() => removeTempDirRobust(dir));
  return dir;
}

async function suspendedByWriter() {
  const dir = await stateDir();
  const run = await handCompiledWriter(dir).run({ text: "long text" });
  expect(run.status).toBe("suspended");
  // A restart: the next workflow reads the snapshot back from disk.
  __resetSnapshotStoresForTests();
  return { dir, runId: run.id };
}

function compiled(dir: string, seen: unknown[]) {
  return Workflow.fromDefinition(definition, {
    generate: (prompt, input) => {
      seen.push(input);
      return `${prompt} done`;
    },
    persistence: { backend: "json", dir },
    approvalDecision: "approved",
  });
}

describe("resume contract of a definition-compiled workflow", () => {
  afterEach(() => __resetSnapshotStoresForTests());

  it("stores the approval step id as the snapshot's current step", async () => {
    const { dir, runId } = await suspendedByWriter();
    const [file] = await readdir(dir);
    const snapshot = JSON.parse(await readFile(join(dir, file ?? ""), "utf8"));
    expect(snapshot).toMatchObject({ runId, workflowName: "summary", currentStepId: "check" });
  });

  it("continues a run the hand-compiled writer suspended, with the value it held", async () => {
    const { dir, runId } = await suspendedByWriter();
    const seen: unknown[] = [];
    const run = await Workflow.resume({
      workflow: compiled(dir, seen),
      runId,
      payload: { approved: true },
    });
    expect(run.status).toBe("completed");
    expect(run.output).toBe("Polish done");
    expect(seen).toEqual([{ result: "summary" }]);
    expect(run.approval).toEqual({ stepId: "check", approved: true });
  });

  it("refuses a run the hand-compiled writer suspended without running later steps", async () => {
    const { dir, runId } = await suspendedByWriter();
    const seen: unknown[] = [];
    const run = await Workflow.resume({
      workflow: compiled(dir, seen),
      runId,
      payload: { approved: false },
    });
    expect(run.status).toBe("completed");
    expect(run.approval).toEqual({ stepId: "check", approved: false });
    expect(run.output).toEqual({ result: "summary" });
    expect(seen).toEqual([]);
  });

  it("lists the writer's suspended run at its approval step", async () => {
    const { dir, runId } = await suspendedByWriter();
    const runs = await compiled(dir, []).listRuns();
    expect(runs).toEqual([
      expect.objectContaining({ runId, status: "suspended", currentStepId: "check" }),
    ]);
  });
});
