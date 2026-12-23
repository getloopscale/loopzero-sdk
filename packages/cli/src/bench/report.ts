/**
 * The benchmark's report: a markdown table per model, and the comparison with a saved baseline.
 *
 * Internal module, not part of the public API.
 */
import type { BenchReport } from "./runner.js";

/** One task's pass rate now and in the baseline, for a model both reports ran. */
export interface BenchDelta {
  readonly model: string;
  readonly taskId: string;
  readonly baseline: number;
  readonly current: number;
}

export class BenchBaselineError extends Error {
  readonly code = "bench_baseline_mismatch";
  constructor(message: string) {
    super(message);
    this.name = "BenchBaselineError";
  }
}

const percent = (rate: number): string => `${Math.round(rate * 100)}%`;

/**
 * The task-by-task change from `baseline` to `current`, for every model and task in both. Throws
 * when the two reports ran different task sets or tool sets, because their rates do not measure the
 * same thing.
 */
export function compareWithBaseline(current: BenchReport, baseline: BenchReport): BenchDelta[] {
  if (current.tasksVersion !== baseline.tasksVersion) {
    throw new BenchBaselineError(
      `the baseline ran task set version ${baseline.tasksVersion} and this run version ${current.tasksVersion}; save a new baseline`,
    );
  }
  const tools = (r: BenchReport): string => [...(r.tools ?? [])].sort().join(", ");
  if (tools(current) !== tools(baseline)) {
    throw new BenchBaselineError(
      `the baseline ran with the tools [${tools(baseline)}] and this run with [${tools(current)}]; save a new baseline`,
    );
  }
  const deltas: BenchDelta[] = [];
  for (const model of current.models) {
    const before = baseline.models.find((m) => m.model === model.model);
    if (before === undefined) continue;
    for (const task of model.tasks) {
      const old = before.tasks.find((t) => t.taskId === task.taskId);
      if (old === undefined) continue;
      deltas.push({
        model: model.model,
        taskId: task.taskId,
        baseline: old.passRate,
        current: task.passRate,
      });
    }
  }
  return deltas;
}

function modelSection(model: BenchReport["models"][number]): string[] {
  const lines = [`## ${model.model}`, "", `Pass rate: ${percent(model.passRate)}`, ""];
  lines.push("| Task | Category | Passed | Pass rate | Failure reasons |", "|---|---|---|---|---|");
  for (const task of model.tasks) {
    const passed = task.attempts.filter((a) => a.passed).length;
    const reasons = [
      ...new Set(task.attempts.flatMap((a) => (a.reason === undefined ? [] : [a.reason]))),
    ]
      .join("; ")
      .replaceAll("|", "\\|");
    lines.push(
      `| ${task.taskId} | ${task.category} | ${passed}/${task.attempts.length} | ${percent(task.passRate)} | ${reasons} |`,
    );
  }
  lines.push("");
  return lines;
}

function deltaSection(deltas: readonly BenchDelta[]): string[] {
  const lines = ["## Compared with the baseline", ""];
  if (deltas.length === 0) {
    lines.push("The baseline has no model and task in common with this run.", "");
    return lines;
  }
  lines.push("| Model | Task | Baseline | Now | Change |", "|---|---|---|---|---|");
  for (const d of deltas) {
    const change = Math.round((d.current - d.baseline) * 100);
    const signed = `${change > 0 ? "+" : ""}${change}`;
    lines.push(
      `| ${d.model} | ${d.taskId} | ${percent(d.baseline)} | ${percent(d.current)} | ${signed} points |`,
    );
  }
  lines.push("");
  return lines;
}

export function formatBenchReport(report: BenchReport, deltas?: readonly BenchDelta[]): string {
  return [
    "# Harness benchmark",
    "",
    `Task set version ${report.tasksVersion}, loopzero-sdk ${report.sdkVersion}, started ${report.startedAt}, ${report.repeats} attempts per task. Tools: ${report.tools.join(", ")}.`,
    "",
    ...report.models.flatMap(modelSection),
    ...(deltas === undefined ? [] : deltaSection(deltas)),
  ].join("\n");
}
