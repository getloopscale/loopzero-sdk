/**
 * `loopzero-sdk bench`: the harness benchmark. Runs the built-in task set against each `--model`,
 * `--repeats` times per task, and writes a markdown report and a JSON report. With `--baseline` it
 * also compares each task's pass rate with a JSON report saved earlier.
 *
 * Every attempt is a real agent run and costs real tokens or subscription quota, so this runs by
 * hand or on a schedule, never on every pull request.
 *
 * Exit codes: `0` the run finished (whatever the pass rates); `2` a bad flag, an output path outside
 * the current directory, or a baseline that cannot be read or ran another task set; `1` a report
 * that cannot be written.
 *
 * Internal module, not part of the public API.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { PathTraversalError, safePathJoin } from "loopzero-sdk/path-safety";
import pc from "picocolors";

import { type BenchDelta, compareWithBaseline, formatBenchReport } from "../bench/report.js";
import {
  type BenchAgentOptions,
  type BenchAttempt,
  type BenchReport,
  runBench,
} from "../bench/runner.js";
import { BENCH_TASKS, type BenchTask } from "../bench/tasks.js";
import { SDK_VERSION } from "../version.js";

/** Flags for {@link runBenchCommand}. */
export interface BenchOptions {
  /** Model ids, e.g. `openai-chatgpt/gpt-6.2-astra`. At least one. */
  model?: string[];
  /** Attempts per task and model. Default 3. */
  repeats?: string;
  /** Seconds before an attempt is cancelled and counted as failed. Default 300. */
  timeout?: string;
  /** Comma-separated task ids; default every task. */
  tasks?: string;
  /** Markdown report path, inside cwd. Default `bench-report.md`. */
  output?: string;
  /** JSON report path, inside cwd. Default `bench-report.json`. */
  json?: string;
  /** A JSON report from an earlier run to compare with. */
  baseline?: string;
}

class BenchUsageError extends Error {
  readonly code = "bench_usage";
}

function positiveInt(flag: string, raw: string | undefined, fallback: number, max: number): number {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > max) {
    throw new BenchUsageError(
      `${flag} must be an integer from 1 to ${max}; got ${JSON.stringify(raw)}`,
    );
  }
  return n;
}

function insideCwd(cwd: string, flag: string, target: string): string {
  try {
    return safePathJoin(cwd, target);
  } catch (err) {
    if (err instanceof PathTraversalError) {
      throw new BenchUsageError(
        `${flag} must be inside the current working directory; got ${target}`,
      );
    }
    throw err;
  }
}

function selectTasks(raw: string | undefined): BenchTask[] {
  if (raw === undefined) return [...BENCH_TASKS];
  const ids = raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const unknown = ids.filter((id) => !BENCH_TASKS.some((t) => t.id === id));
  if (unknown.length > 0 || ids.length === 0) {
    throw new BenchUsageError(
      `unknown task ${unknown.join(", ") || "(none given)"}; the tasks are ${BENCH_TASKS.map((t) => t.id).join(", ")}`,
    );
  }
  return BENCH_TASKS.filter((t) => ids.includes(t.id));
}

function readBaseline(path: string): BenchReport {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new BenchUsageError(
      `cannot read the baseline ${path}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const report = parsed as Partial<BenchReport>;
  if (typeof report.tasksVersion !== "number" || !Array.isArray(report.models)) {
    throw new BenchUsageError(`${path} is not a report written by loopzero-sdk bench`);
  }
  return report as BenchReport;
}

interface BenchPlan {
  models: string[];
  repeats: number;
  timeoutMs: number;
  tasks: BenchTask[];
  output: string;
  json: string;
  baseline?: BenchReport;
}

function parsePlan(opts: BenchOptions, cwd: string): BenchPlan {
  const models = (opts.model ?? []).filter((m) => m.trim().length > 0);
  if (models.length === 0) throw new BenchUsageError("pass at least one --model");
  return {
    models,
    repeats: positiveInt("--repeats", opts.repeats, 3, 50),
    timeoutMs: positiveInt("--timeout", opts.timeout, 300, 3600) * 1000,
    tasks: selectTasks(opts.tasks),
    output: insideCwd(cwd, "--output", opts.output ?? "bench-report.md"),
    json: insideCwd(cwd, "--json", opts.json ?? "bench-report.json"),
    ...(opts.baseline === undefined ? {} : { baseline: readBaseline(opts.baseline) }),
  };
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function printAttempt(model: string, task: BenchTask, attempt: BenchAttempt): void {
  const mark = attempt.passed ? pc.green("pass") : pc.red("fail");
  const why = attempt.reason === undefined ? "" : pc.gray(` (${attempt.reason})`);
  process.stdout.write(
    `${mark} ${model} ${task.id} ${Math.round(attempt.durationMs / 1000)}s${why}\n`,
  );
}

/**
 * Run the benchmark. `agentOptions` lets a test point every model at a fake server; the command
 * line never sets it.
 */
export async function runBenchCommand(
  opts: BenchOptions,
  agentOptions?: (model: string) => BenchAgentOptions,
): Promise<number> {
  let plan: BenchPlan;
  try {
    plan = parsePlan(opts, process.cwd());
  } catch (err) {
    process.stderr.write(`${pc.red("error:")} ${messageOf(err)}\n`);
    return 2;
  }
  const report = await runBench({
    models: plan.models,
    tasks: plan.tasks,
    repeats: plan.repeats,
    timeoutMs: plan.timeoutMs,
    sdkVersion: SDK_VERSION,
    ...(agentOptions === undefined ? {} : { agentOptions }),
    onAttempt: printAttempt,
  });
  return finish(plan, report);
}

function finish(plan: BenchPlan, report: BenchReport): number {
  let deltas: BenchDelta[] | undefined;
  let mismatch: unknown;
  try {
    deltas = plan.baseline === undefined ? undefined : compareWithBaseline(report, plan.baseline);
  } catch (err) {
    mismatch = err;
  }
  try {
    // The run is worth keeping even when its baseline does not match: write it, then say so.
    writeReports(plan.output, plan.json, report, deltas);
  } catch (err) {
    process.stderr.write(`${pc.red("error:")} cannot write the report: ${messageOf(err)}\n`);
    return 1;
  }
  if (mismatch !== undefined) {
    process.stderr.write(`${pc.red("error:")} ${messageOf(mismatch)}\n`);
    return 2;
  }
  for (const model of report.models) {
    process.stdout.write(
      `${model.model}: ${Math.round(model.passRate * 100)}% of attempts passed\n`,
    );
  }
  process.stdout.write(`report: ${plan.output}\njson: ${plan.json}\n`);
  return 0;
}

function writeReports(
  output: string,
  json: string,
  report: BenchReport,
  deltas?: readonly BenchDelta[],
): void {
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, formatBenchReport(report, deltas), "utf8");
  mkdirSync(dirname(json), { recursive: true });
  writeFileSync(json, `${JSON.stringify(report, null, 2)}\n`, "utf8");
}
