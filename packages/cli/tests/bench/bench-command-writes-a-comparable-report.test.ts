/**
 * `loopzero-sdk bench` end to end against the SDK's fake model server: the scripted reply answers the
 * research task and leaves every file task undone, so the report must tell the two apart, and a
 * second run must compare itself with the first.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type FakeModelServer, startFakeModelServer } from "loopzero-sdk/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BenchReport } from "../../src/bench/runner.js";
import { runBenchCommand } from "../../src/commands/bench.js";

let savedCwd: string;
let home: string;
let scratch: string;
let server: FakeModelServer;

beforeEach(async () => {
  savedCwd = process.cwd();
  scratch = mkdtempSync(join(tmpdir(), "lz-bench-cmd-"));
  home = mkdtempSync(join(tmpdir(), "lz-bench-home-"));
  vi.stubEnv("LOOPZERO_HOME", home);
  process.chdir(scratch);
  server = await startFakeModelServer({
    reply: "The exports service has the open incident, rollback code LANTERN-58.",
  });
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.chdir(savedCwd);
  await server.close();
  rmSync(scratch, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

const fake = () => ({ model: server.model, apiKey: "sk-test-0123456789abcdef" });
const readReport = (path: string): BenchReport =>
  JSON.parse(readFileSync(path, "utf8")) as BenchReport;

describe("loopzero-sdk bench", () => {
  it("reports a pass rate per task and per model", async () => {
    const code = await runBenchCommand(
      { model: ["fake-a"], repeats: "2", tasks: "find-in-notes,write-config" },
      fake,
    );

    expect(code).toBe(0);
    const report = readReport(join(scratch, "bench-report.json"));
    expect(report.repeats).toBe(2);
    const [model] = report.models;
    expect(model!.model).toBe("fake-a");
    const rates = Object.fromEntries(model!.tasks.map((t) => [t.taskId, t.passRate]));
    expect(rates).toEqual({ "find-in-notes": 1, "write-config": 0 });
    expect(model!.passRate).toBe(0.5);
    const config = model!.tasks.find((t) => t.taskId === "write-config");
    expect(config!.attempts[0]!.reason).toBe("config.json is missing");
    const markdown = readFileSync(join(scratch, "bench-report.md"), "utf8");
    expect(markdown).toContain("| write-config | file-edit | 0/2 | 0% | config.json is missing |");
  });

  it("compares a second run with the first as its baseline", async () => {
    await runBenchCommand(
      { model: ["fake-a"], repeats: "1", tasks: "find-in-notes", json: "base.json" },
      fake,
    );

    const code = await runBenchCommand(
      { model: ["fake-a"], repeats: "1", tasks: "find-in-notes", baseline: "base.json" },
      fake,
    );

    expect(code).toBe(0);
    const markdown = readFileSync(join(scratch, "bench-report.md"), "utf8");
    expect(markdown).toContain("| fake-a | find-in-notes | 100% | 100% | 0 points |");
  });

  it("refuses a baseline from another task set version, and still writes the run", async () => {
    await runBenchCommand(
      { model: ["fake-a"], repeats: "1", tasks: "find-in-notes", json: "base.json" },
      fake,
    );
    const base = readReport(join(scratch, "base.json"));
    writeFileSync(
      join(scratch, "base.json"),
      JSON.stringify({ ...base, tasksVersion: base.tasksVersion + 1 }),
    );

    const code = await runBenchCommand(
      { model: ["fake-a"], repeats: "1", tasks: "find-in-notes", baseline: "base.json" },
      fake,
    );

    expect(code).toBe(2);
    expect(readReport(join(scratch, "bench-report.json")).models).toHaveLength(1);
  });

  it("refuses a baseline that ran with other tools", async () => {
    await runBenchCommand(
      { model: ["fake-a"], repeats: "1", tasks: "find-in-notes", json: "base.json" },
      fake,
    );
    const base = readReport(join(scratch, "base.json"));
    writeFileSync(join(scratch, "base.json"), JSON.stringify({ ...base, tools: ["read_file"] }));

    const code = await runBenchCommand(
      { model: ["fake-a"], repeats: "1", tasks: "find-in-notes", baseline: "base.json" },
      fake,
    );

    expect(code).toBe(2);
  });

  it("gives every attempt's agent the file tools and records them", async () => {
    await runBenchCommand({ model: ["fake-a"], repeats: "1", tasks: "find-in-notes" }, fake);

    const advertised = (server.requests[0]!.tools as Array<{ function: { name: string } }>).map(
      (t) => t.function.name,
    );
    const recorded = readReport(join(scratch, "bench-report.json")).tools;
    expect(recorded.length).toBeGreaterThan(0);
    for (const name of recorded) expect(advertised).toContain(name);
  });

  it("refuses a run with no model before it starts", async () => {
    expect(await runBenchCommand({ tasks: "find-in-notes" }, fake)).toBe(2);
    expect(server.requests).toHaveLength(0);
  });

  it("refuses an output path outside the current directory", async () => {
    expect(await runBenchCommand({ model: ["fake-a"], output: "../escape.md" }, fake)).toBe(2);
    expect(server.requests).toHaveLength(0);
  });

  it("refuses an unknown task id", async () => {
    expect(await runBenchCommand({ model: ["fake-a"], tasks: "no-such-task" }, fake)).toBe(2);
  });
});
