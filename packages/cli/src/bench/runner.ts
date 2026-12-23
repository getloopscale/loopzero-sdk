/**
 * Runs the harness benchmark: every task, several times, against each model in turn. Models run one
 * after another and tasks one at a time, because a subscription backend rate-limits parallel use and
 * a benchmark that trips the limit measures the limit.
 *
 * Internal module, not part of the public API.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { Agent, type CustomTool } from "loopzero-sdk";
import {
  createEditFileTool,
  createGlobTool,
  createListDirTool,
  createReadFileTool,
  createSearchTextTool,
  createWriteFileTool,
} from "loopzero-sdk-tools";

import { BENCH_TASKS_VERSION, type BenchTask } from "./tasks.js";

/** The outcome of one attempt at one task. */
export interface BenchAttempt {
  readonly passed: boolean;
  /** Why it failed: the check's reason, the run's error, or the timeout. */
  readonly reason?: string;
  readonly durationMs: number;
}

export interface BenchTaskResult {
  readonly taskId: string;
  readonly category: BenchTask["category"];
  readonly attempts: readonly BenchAttempt[];
  /** Passed attempts over attempts, from 0 to 1. */
  readonly passRate: number;
}

export interface BenchModelResult {
  readonly model: string;
  readonly tasks: readonly BenchTaskResult[];
  /** Passed attempts over attempts, across every task. */
  readonly passRate: number;
}

/** What `loopzero-sdk bench` writes as JSON, and reads back as a baseline. */
export interface BenchReport {
  readonly tasksVersion: number;
  readonly sdkVersion: string;
  /** The tools every attempt's agent had, by name. */
  readonly tools: readonly string[];
  readonly startedAt: string;
  readonly repeats: number;
  readonly models: readonly BenchModelResult[];
}

/** Agent options the runner sets per attempt; a test points `model` at a fake server. */
export type BenchAgentOptions = Omit<Parameters<typeof Agent.create>[0], "local">;

export interface RunBenchOptions {
  readonly models: readonly string[];
  readonly tasks: readonly BenchTask[];
  readonly repeats: number;
  /** An attempt still running after this is cancelled and counted as failed. */
  readonly timeoutMs: number;
  readonly sdkVersion: string;
  /** The agent options for one model; the default runs the model id with the stored credentials. */
  readonly agentOptions?: (model: string) => BenchAgentOptions;
  /** Called after each attempt, for progress output. */
  readonly onAttempt?: (model: string, task: BenchTask, attempt: BenchAttempt) => void;
}

const passRateOf = (attempts: readonly BenchAttempt[]): number =>
  attempts.length === 0 ? 0 : attempts.filter((a) => a.passed).length / attempts.length;

async function seed(dir: string, files: Readonly<Record<string, string>>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    const target = join(dir, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, text, "utf8");
  }
}

/**
 * The file tools a coding agent built on the SDK is given: read, write, edit, list, glob and search,
 * all confined to the attempt's directory. No shell, so a task is solved through the tools the
 * harness ships and the benchmark measures them.
 */
export function benchTools(dir: string): CustomTool[] {
  const projectRoot = dir;
  return [
    createReadFileTool({ projectRoot }),
    createWriteFileTool({ projectRoot }),
    createEditFileTool({ projectRoot, backup: false }),
    createListDirTool({ projectRoot }),
    createGlobTool({ projectRoot }),
    createSearchTextTool({ projectRoot }),
  ];
}

function defaultAgentOptions(model: string): BenchAgentOptions {
  return { model: { id: model } };
}

type Verdict = Omit<BenchAttempt, "durationMs">;

/** Send the task's prompt and check what the run left; a run past `timeoutMs` is cancelled. */
async function runAndCheck(
  agent: Awaited<ReturnType<typeof Agent.create>>,
  task: BenchTask,
  dir: string,
  timeoutMs: number,
): Promise<Verdict> {
  const run = await agent.send(task.prompt);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  const outcome = await Promise.race([run.wait(), timedOut]).finally(() => clearTimeout(timer));
  if (outcome === "timeout") {
    await run.cancel();
    return { passed: false, reason: `timed out after ${timeoutMs} ms` };
  }
  if (outcome.status !== "finished") {
    const detail = outcome.error?.message;
    return {
      passed: false,
      reason: `run ended ${outcome.status}${detail === undefined ? "" : `: ${detail}`}`,
    };
  }
  const check = await task.check(dir, outcome.result ?? "");
  return check.reason === undefined
    ? { passed: check.passed }
    : { passed: check.passed, reason: check.reason };
}

async function attempt(
  model: string,
  task: BenchTask,
  options: RunBenchOptions,
): Promise<BenchAttempt> {
  const started = Date.now();
  const dir = await mkdtemp(join(tmpdir(), `loopzero-bench-${task.id}-`));
  let agent: Awaited<ReturnType<typeof Agent.create>> | undefined;
  let verdict: Verdict;
  try {
    await seed(dir, task.files);
    agent = await Agent.create({
      ...(options.agentOptions ?? defaultAgentOptions)(model),
      // Each attempt starts from nothing: no project settings, memory or earlier sessions.
      local: { cwd: dir, settingSources: [] },
      tools: benchTools(dir),
      memory: { enabled: false },
    });
    verdict = await runAndCheck(agent, task, dir, options.timeoutMs);
  } catch (err) {
    verdict = {
      passed: false,
      reason: `attempt failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    await agent?.dispose();
    await rm(dir, { recursive: true, force: true });
  }
  return { ...verdict, durationMs: Date.now() - started };
}

export async function runBench(options: RunBenchOptions): Promise<BenchReport> {
  const startedAt = new Date().toISOString();
  const models: BenchModelResult[] = [];
  for (const model of options.models) {
    const tasks: BenchTaskResult[] = [];
    for (const task of options.tasks) {
      const attempts: BenchAttempt[] = [];
      for (let i = 0; i < options.repeats; i++) {
        const result = await attempt(model, task, options);
        attempts.push(result);
        options.onAttempt?.(model, task, result);
      }
      tasks.push({
        taskId: task.id,
        category: task.category,
        attempts,
        passRate: passRateOf(attempts),
      });
    }
    models.push({ model, tasks, passRate: passRateOf(tasks.flatMap((t) => t.attempts)) });
  }
  return {
    tasksVersion: BENCH_TASKS_VERSION,
    sdkVersion: options.sdkVersion,
    tools: benchTools(tmpdir()).map((t) => t.name),
    startedAt,
    repeats: options.repeats,
    models,
  };
}
