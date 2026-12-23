/**
 * Every benchmark task's check passes a correct solution and fails the untouched starting state,
 * so a pass rate measures the model and not a check that always agrees.
 */
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BENCH_TASKS, type BenchTask } from "../../src/bench/tasks.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lz-bench-task-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function seed(task: BenchTask): void {
  for (const [path, text] of Object.entries(task.files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

const write = (path: string, text: string): void => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};

/** A correct solution per task: the files it leaves and the reply it gives. */
const solutions: Record<string, () => string> = {
  "fix-off-by-one": () => {
    const text = readFileSync(join(dir, "range.js"), "utf8").replace("i < end", "i <= end");
    write("range.js", text);
    return "Fixed.";
  },
  "implement-from-spec": () => {
    write(
      "slug.js",
      'function slugify(t) { return t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""); }\nmodule.exports = { slugify };\n',
    );
    return "Done.";
  },
  "rename-across-files": () => {
    for (const f of ["users.js", "greet.js", "audit.js"]) {
      write(f, readFileSync(join(dir, f), "utf8").replaceAll("getUserName", "displayName"));
    }
    return "Renamed.";
  },
  "write-config": () => {
    write(
      "config.json",
      JSON.stringify({ port: 8443, retries: 4, region: "eu-west-2", debug: false }),
    );
    return "Written.";
  },
  "find-in-notes": () =>
    "The exports service has the open incident; its rollback code is LANTERN-58.",
  "find-in-large-log": () => "Job 104321 failed with error code E-7731.",
  "follow-checklist": () => {
    write("out/count.txt", "7\n");
    write("out/unique.txt", "apple\nfig\nkiwi\npear\nplum\n");
    write("out/longest.txt", "apple\n");
    appendFileSync(join(dir, "CHECKLIST.md"), "done: 3 files\n");
    return "All four steps are done.";
  },
};

describe("the benchmark task checks", () => {
  it("cover every task with a solution", () => {
    expect(Object.keys(solutions).sort()).toEqual(BENCH_TASKS.map((t) => t.id).sort());
  });

  for (const task of BENCH_TASKS) {
    it(`${task.id}: passes a correct solution`, async () => {
      seed(task);
      const reply = solutions[task.id]!();
      expect(await task.check(dir, reply)).toEqual({ passed: true });
    });

    it(`${task.id}: fails the starting state with a reason`, async () => {
      seed(task);
      const result = await task.check(dir, "I could not do it.");
      expect(result.passed).toBe(false);
      expect(result.reason).toMatch(/\S/);
    });
  }

  it("fix-off-by-one: fails a fix that breaks a case the prompt did not name", async () => {
    const task = BENCH_TASKS.find((t) => t.id === "fix-off-by-one")!;
    seed(task);
    write(
      "range.js",
      "function range(a, b) { return a === 1 && b === 3 ? [1, 2, 3] : []; }\nmodule.exports = { range };\n",
    );
    expect(await task.check(dir, "")).toEqual({ passed: false, reason: "range(5, 5) returned []" });
  });
});
