import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  loadWorkflowDir,
  validateWorkflowDefinition,
  Workflow,
  WorkflowDefinitionError,
  type WorkflowDefinitionRules,
} from "../../src/workflow.js";
import { removeTempDirRobust } from "../helpers/temp-workspace.js";

/**
 * Rules an app layers over the definition schema: a name grammar (a workflow name often becomes a
 * tool name), limits, reserved names, and how unknown keys are treated. Every violation is a
 * `WorkflowDefinitionError` naming the file and the field.
 */
const toolSafe: WorkflowDefinitionRules = {
  namePattern: /^[a-z][a-z0-9_]{0,40}$/,
  stepIdPattern: /^[a-z][a-z0-9_-]{0,40}$/,
  maxSteps: 2,
  maxPromptLength: 10,
  reservedNames: ["triage"],
};

const valid = { name: "notes", steps: [{ id: "draft", prompt: "Draft" }] };

function rejection(input: unknown, rules: WorkflowDefinitionRules = toolSafe) {
  try {
    validateWorkflowDefinition(input, rules, "notes.json");
  } catch (error) {
    return error;
  }
  throw new Error("expected the definition to be rejected");
}

describe("validateWorkflowDefinition", () => {
  it("accepts a definition inside every rule", () => {
    expect(validateWorkflowDefinition(valid, toolSafe, "notes.json").name).toBe("notes");
  });

  it("rejects a name outside the name grammar at field name", () => {
    expect(rejection({ ...valid, name: "Notes-1" })).toMatchObject({
      file: "notes.json",
      field: "name",
    });
  });

  it("rejects a step id outside the step-id grammar at its field", () => {
    const err = rejection({ ...valid, steps: [{ id: "1draft", prompt: "Draft" }] });
    expect(err).toBeInstanceOf(WorkflowDefinitionError);
    expect(err).toMatchObject({ field: "steps.0.id" });
  });

  it("accepts exactly maxSteps steps", () => {
    const steps = [
      { id: "a", prompt: "p" },
      { id: "b", prompt: "p" },
    ];
    expect(validateWorkflowDefinition({ ...valid, steps }, toolSafe).steps).toHaveLength(2);
  });

  it("rejects one step more than maxSteps at field steps", () => {
    const steps = ["a", "b", "c"].map((id) => ({ id, prompt: "p" }));
    expect(rejection({ ...valid, steps })).toMatchObject({ field: "steps" });
  });

  it("rejects a prompt longer than maxPromptLength at its field", () => {
    const err = rejection({ ...valid, steps: [{ id: "draft", prompt: "x".repeat(11) }] });
    expect(err).toMatchObject({ field: "steps.0.prompt" });
  });

  it("rejects a reserved name", () => {
    const err = rejection({ ...valid, name: "triage" }) as WorkflowDefinitionError;
    expect(err.field).toBe("name");
    expect(err.message).toContain("reserved");
  });

  it("rejects an unknown key by default", () => {
    expect(rejection({ ...valid, $schema: "./workflow.schema.json" }, {})).toBeInstanceOf(
      WorkflowDefinitionError,
    );
  });

  it("ignores unknown keys when the rules say so", () => {
    const input = {
      ...valid,
      version: 2,
      steps: [{ id: "draft", prompt: "Draft", comment: "first pass" }],
    };
    const def = validateWorkflowDefinition(input, { unknownKeys: "ignore" });
    expect(def).toEqual(valid);
  });

  it("still rejects a step that is both a prompt and an approval when ignoring unknown keys", () => {
    const input = { ...valid, steps: [{ id: "draft", prompt: "Draft", approve: true }] };
    expect(rejection(input, { unknownKeys: "ignore" })).toMatchObject({ field: "steps.0" });
  });

  it("applies the rules given to Workflow.fromDefinition", () => {
    expect(() =>
      Workflow.fromDefinition(
        { ...valid, name: "triage" },
        { generate: () => "", rules: toolSafe },
      ),
    ).toThrow(WorkflowDefinitionError);
  });
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "wfrules-"));
  onTestFinished(() => removeTempDirRobust(dir));
  return dir;
}

describe("loadWorkflowDir across files", () => {
  it("rejects a second file that repeats a workflow name, naming both files", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "a.json"), JSON.stringify(valid));
    await writeFile(join(dir, "b.json"), JSON.stringify(valid));
    const err = await loadWorkflowDir(dir, { generate: () => "" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WorkflowDefinitionError);
    expect(err).toMatchObject({ file: "b.json", field: "name" });
    expect((err as Error).message).toContain("a.json");
  });

  it("keeps the first file and reports the duplicate through onInvalid", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "a.json"), JSON.stringify(valid));
    await writeFile(join(dir, "b.json"), JSON.stringify(valid));
    const reported: string[] = [];
    const list = await loadWorkflowDir(dir, {
      generate: () => "",
      onInvalid: (file) => reported.push(file),
    });
    expect(list).toHaveLength(1);
    expect(reported).toEqual(["b.json"]);
  });

  it("applies the rules to every file", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "a.json"), JSON.stringify({ ...valid, name: "triage" }));
    const err = await loadWorkflowDir(dir, { generate: () => "", rules: toolSafe }).catch(
      (e: unknown) => e,
    );
    expect(err).toMatchObject({ file: "a.json", field: "name" });
  });
});
