/**
 * A linear workflow described as data, and the loader for a directory of them.
 *
 * One JSON object per `.json` file:
 *
 * ```json
 * { "name": "release", "steps": [{ "id": "draft", "prompt": "Draft notes" }, { "id": "ok", "approve": true }] }
 * ```
 *
 * A step is `{ id, prompt }` (calls the `generate` callback of `Workflow.fromDefinition`) or
 * `{ id, approve: true, decision? }` (suspends until `Workflow.resume`). An optional top-level
 * `description` is kept on the compiled workflow. Ids use the step-id grammar
 * `^[a-z0-9][a-z0-9_-]*$` and are unique within the workflow.
 *
 * @public
 */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { ConfigurationError } from "./errors.js";

const StepIdSchema = z
  .string()
  .max(64)
  .regex(/^[a-z0-9][a-z0-9_-]*$/, "must match ^[a-z0-9][a-z0-9_-]*$");

const PromptStepSchema = z.object({ id: StepIdSchema, prompt: z.string().min(1) }).strict();
const ApproveStepSchema = z
  .object({
    id: StepIdSchema,
    approve: z.literal(true),
    decision: z.enum(["payload", "approved"]).optional(),
  })
  .strict();

export const WorkflowDefinitionSchema = z
  .object({
    name: z.string().min(1).max(128),
    description: z.string().min(1).max(500).optional(),
    steps: z.array(z.union([PromptStepSchema, ApproveStepSchema])).min(1),
  })
  .strict()
  .superRefine((def, ctx) => {
    const seen = new Set<string>();
    def.steps.forEach((step, i) => {
      if (seen.has(step.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["steps", i, "id"],
          message: `duplicate step id "${step.id}"`,
        });
      }
      seen.add(step.id);
    });
  });

/** A prompt step: calls `generate(prompt, ...)` with the previous step's value. @public */
export interface WorkflowPromptStepDefinition {
  readonly id: string;
  readonly prompt: string;
}
/** An approval step: suspends the run until `Workflow.resume`. @public */
export interface WorkflowApprovalStepDefinition {
  readonly id: string;
  readonly approve: true;
  /**
   * `"payload"` (default): the resume payload becomes the next value. `"approved"`: the resume payload
   * must be `{ approved: boolean }`; `true` continues with the value held before the approval, `false`
   * completes the run with that value and skips the remaining steps.
   */
  readonly decision?: "payload" | "approved";
}
/** A linear workflow as data. @public */
export interface WorkflowDefinition {
  readonly name: string;
  /** Optional human description (1-500 chars), exposed by `Workflow.describe()`. */
  readonly description?: string;
  readonly steps: ReadonlyArray<WorkflowPromptStepDefinition | WorkflowApprovalStepDefinition>;
}

/**
 * Thrown for a definition that is not valid. `file` is set when it came from a directory; `field` is
 * the dotted path of the offending field (for example `steps.1.id`), or `""` for the whole document.
 *
 * @public
 */
export class WorkflowDefinitionError extends ConfigurationError {
  override readonly name = "WorkflowDefinitionError";
  constructor(
    public readonly file: string | undefined,
    public readonly field: string,
    public readonly detail: string,
  ) {
    super(
      `Invalid workflow definition${file !== undefined ? ` in ${file}` : ""}${field !== "" ? ` at "${field}"` : ""}: ${detail}`,
      { code: "workflow_definition_invalid" },
    );
  }
}

/**
 * Rules an app adds on top of the definition schema, for example because a workflow name becomes a
 * tool name. Every rule is optional and none applies by default. A violation throws
 * {@link WorkflowDefinitionError} naming the field.
 *
 * @public
 */
export interface WorkflowDefinitionRules {
  /** A workflow name must match it (anchor it with `^…$` to match the whole name). */
  readonly namePattern?: RegExp;
  /** Each step id must match it, on top of the step-id grammar `^[a-z0-9][a-z0-9_-]*$`. */
  readonly stepIdPattern?: RegExp;
  /** The most steps a definition may have (a positive integer). */
  readonly maxSteps?: number;
  /** The longest prompt a prompt step may have, in UTF-16 code units (a positive integer). */
  readonly maxPromptLength?: number;
  /** Names a definition may not take, such as the workflows the app registers itself. */
  readonly reservedNames?: ReadonlyArray<string>;
  /**
   * `"reject"` (default): a key the format does not define fails validation. `"ignore"`: such keys,
   * at the top level and in a step, are dropped before validation, as a JSON `$schema` key would be.
   */
  readonly unknownKeys?: "reject" | "ignore";
}

const TOP_LEVEL_KEYS = ["name", "description", "steps"] as const;
const STEP_KEYS = ["id", "prompt", "approve", "decision"] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pickKeys(value: unknown, keys: ReadonlyArray<string>): unknown {
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(keys.filter((k) => k in value).map((k) => [k, value[k]]));
}

function dropUnknownKeys(input: unknown): unknown {
  const top = pickKeys(input, TOP_LEVEL_KEYS);
  if (!isPlainObject(top) || !Array.isArray(top.steps)) return top;
  return { ...top, steps: top.steps.map((step: unknown) => pickKeys(step, STEP_KEYS)) };
}

function assertPositiveLimit(rule: string, value: number | undefined): void {
  if (value !== undefined && (!Number.isInteger(value) || value < 1)) {
    throw new ConfigurationError(`WorkflowDefinitionRules.${rule} must be a positive integer`, {
      code: "workflow_definition_rules_invalid",
    });
  }
}

type RuleViolation = [field: string, detail: string];

function nameViolation(name: string, rules: WorkflowDefinitionRules): RuleViolation | undefined {
  if (rules.namePattern !== undefined && name.search(rules.namePattern) === -1) {
    return ["name", `must match ${rules.namePattern}`];
  }
  if (rules.reservedNames?.includes(name) === true) return ["name", `"${name}" is reserved`];
  return undefined;
}

function stepViolation(
  step: WorkflowDefinition["steps"][number],
  index: number,
  rules: WorkflowDefinitionRules,
): RuleViolation | undefined {
  if (rules.stepIdPattern !== undefined && step.id.search(rules.stepIdPattern) === -1) {
    return [`steps.${index}.id`, `must match ${rules.stepIdPattern}`];
  }
  const max = rules.maxPromptLength;
  if ("prompt" in step && max !== undefined && step.prompt.length > max) {
    const length = step.prompt.length;
    return [`steps.${index}.prompt`, `is ${length} characters, more than the ${max} allowed`];
  }
  return undefined;
}

/** The first rule `def` breaks, or undefined when it keeps them all. */
function firstRuleViolation(
  def: WorkflowDefinition,
  rules: WorkflowDefinitionRules,
): RuleViolation | undefined {
  const byName = nameViolation(def.name, rules);
  if (byName !== undefined) return byName;
  if (rules.maxSteps !== undefined && def.steps.length > rules.maxSteps) {
    return ["steps", `has ${def.steps.length} steps, more than the ${rules.maxSteps} allowed`];
  }
  for (const [index, step] of def.steps.entries()) {
    const byStep = stepViolation(step, index, rules);
    if (byStep !== undefined) return byStep;
  }
  return undefined;
}

/**
 * Validate `input` as a {@link WorkflowDefinition}, then against `rules`. Throws
 * {@link WorkflowDefinitionError} naming `file` (when given) and the first offending field, or a
 * `ConfigurationError` when `rules` itself is not valid.
 *
 * @public
 */
export function validateWorkflowDefinition(
  input: unknown,
  rules: WorkflowDefinitionRules,
  file?: string,
): WorkflowDefinition {
  assertPositiveLimit("maxSteps", rules.maxSteps);
  assertPositiveLimit("maxPromptLength", rules.maxPromptLength);
  const candidate = rules.unknownKeys === "ignore" ? dropUnknownKeys(input) : input;
  const result = WorkflowDefinitionSchema.safeParse(candidate);
  if (!result.success) {
    const issue = result.error.issues[0];
    const field = (issue?.path ?? []).join(".");
    throw new WorkflowDefinitionError(file, field, issue?.message ?? "invalid");
  }
  const violation = firstRuleViolation(result.data, rules);
  if (violation !== undefined) throw new WorkflowDefinitionError(file, ...violation);
  return result.data;
}

/**
 * Validate `input` as a {@link WorkflowDefinition}; throws {@link WorkflowDefinitionError}. The same as
 * {@link validateWorkflowDefinition} with no rules.
 *
 * @public
 */
export function parseWorkflowDefinition(input: unknown, file?: string): WorkflowDefinition {
  return validateWorkflowDefinition(input, {}, file);
}

/** Read and validate one `.json` definition file in `dir`; errors name `file`. @internal */
export async function readDefinitionFile(
  dir: string,
  file: string,
  rules?: WorkflowDefinitionRules,
): Promise<WorkflowDefinition> {
  let json: unknown;
  try {
    json = JSON.parse(await readFile(join(dir, file), "utf8"));
  } catch (cause) {
    throw new WorkflowDefinitionError(file, "", `not valid JSON: ${(cause as Error).message}`);
  }
  return validateWorkflowDefinition(json, rules ?? {}, file);
}

/** The `*.json` file names directly in `dir`, in filename order. @internal */
export async function listDefinitionFiles(dir: string): Promise<string[]> {
  return (await readdir(dir))
    .filter((f) => f.endsWith(".json"))
    .sort((a, b) => a.localeCompare(b, "en"));
}
