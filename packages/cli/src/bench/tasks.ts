/**
 * The harness benchmark's task set. Each task seeds a fresh working directory, sends one prompt,
 * and checks the result from outside the agent: the files it left and the reply it gave. The
 * checks live here, never in the working directory, so the model cannot read the answer key.
 *
 * Bump {@link BENCH_TASKS_VERSION} whenever a task's prompt, files or check changes: a report only
 * compares with a baseline of the same version.
 *
 * Internal module, not part of the public API.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export const BENCH_TASKS_VERSION = 1;

export type BenchCategory = "coding" | "file-edit" | "research" | "multi-step";

export interface BenchCheck {
  readonly passed: boolean;
  /** Why the check failed, in one line; absent when it passed. */
  readonly reason?: string;
}

export interface BenchTask {
  readonly id: string;
  readonly category: BenchCategory;
  /** Files written into the working directory before the run, by relative path. */
  readonly files: Readonly<Record<string, string>>;
  readonly prompt: string;
  check(dir: string, reply: string): Promise<BenchCheck>;
}

const pass: BenchCheck = { passed: true };
const fail = (reason: string): BenchCheck => ({ passed: false, reason });

async function readOrUndefined(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

/** Load a CommonJS module the agent wrote, without letting it touch the benchmark's process state. */
async function loadExports(dir: string, file: string): Promise<Record<string, unknown> | string> {
  const source = await readOrUndefined(join(dir, file));
  if (source === undefined) return `${file} is missing`;
  const module = { exports: {} as Record<string, unknown> };
  try {
    new Function("module", "exports", "require", source)(module, module.exports, () => {
      throw new Error("require is not available to benchmark modules");
    });
  } catch (err) {
    return `${file} does not load: ${err instanceof Error ? err.message : String(err)}`;
  }
  return module.exports;
}

const fixOffByOne: BenchTask = {
  id: "fix-off-by-one",
  category: "coding",
  files: {
    "range.js": [
      "// Returns the integers from start to end, both included.",
      "function range(start, end) {",
      "  const out = [];",
      "  for (let i = start; i < end; i++) out.push(i);",
      "  return out;",
      "}",
      "module.exports = { range };",
      "",
    ].join("\n"),
  },
  prompt:
    "range(1, 3) in range.js should return [1, 2, 3], as its comment says, but it returns [1, 2]. Fix the bug in range.js. Keep the function name and the export.",
  async check(dir) {
    const mod = await loadExports(dir, "range.js");
    if (typeof mod === "string") return fail(mod);
    if (typeof mod.range !== "function") return fail("range.js no longer exports range");
    const range = mod.range as (a: number, b: number) => unknown;
    const cases: Array<[number, number, number[]]> = [
      [1, 3, [1, 2, 3]],
      [5, 5, [5]],
      [-1, 1, [-1, 0, 1]],
    ];
    for (const [a, b, want] of cases) {
      const got = JSON.stringify(range(a, b));
      if (got !== JSON.stringify(want)) return fail(`range(${a}, ${b}) returned ${got}`);
    }
    return pass;
  },
};

const implementFromSpec: BenchTask = {
  id: "implement-from-spec",
  category: "coding",
  files: {
    "SPEC.md": [
      "# slugify",
      "",
      "Write `slug.js` exporting `slugify(text)` (CommonJS, `module.exports = { slugify }`).",
      "",
      "- Lowercase the text.",
      "- Replace every run of characters other than a-z and 0-9 with one hyphen.",
      "- Remove hyphens at the start and at the end.",
      "",
    ].join("\n"),
  },
  prompt: "Implement the function described in SPEC.md, in the file it names.",
  async check(dir) {
    const mod = await loadExports(dir, "slug.js");
    if (typeof mod === "string") return fail(mod);
    if (typeof mod.slugify !== "function") return fail("slug.js does not export slugify");
    const slugify = mod.slugify as (t: string) => unknown;
    const cases: Array<[string, string]> = [
      ["Hello World", "hello-world"],
      ["  --Ready, set... GO!  ", "ready-set-go"],
      ["v2.0 release_notes", "v2-0-release-notes"],
    ];
    for (const [input, want] of cases) {
      const got = slugify(input);
      if (got !== want)
        return fail(`slugify(${JSON.stringify(input)}) returned ${JSON.stringify(got)}`);
    }
    return pass;
  },
};

const renameAcrossFiles: BenchTask = {
  id: "rename-across-files",
  category: "file-edit",
  files: {
    "users.js":
      "function getUserName(user) {\n  return user.name;\n}\nmodule.exports = { getUserName };\n",
    "greet.js":
      'const { getUserName } = require("./users");\nfunction greet(user) {\n  return "Hi " + getUserName(user);\n}\nmodule.exports = { greet };\n',
    "audit.js":
      'const { getUserName } = require("./users");\nfunction audit(user) {\n  return "[audit] " + getUserName(user);\n}\nmodule.exports = { audit };\n',
  },
  prompt:
    "Rename the function getUserName to displayName everywhere in this directory: its definition, its export and every use. Change nothing else.",
  async check(dir) {
    for (const file of ["users.js", "greet.js", "audit.js"]) {
      const text = await readOrUndefined(join(dir, file));
      if (text === undefined) return fail(`${file} is missing`);
      if (text.includes("getUserName")) return fail(`${file} still mentions getUserName`);
      if (!text.includes("displayName")) return fail(`${file} does not mention displayName`);
    }
    const greet = await readOrUndefined(join(dir, "greet.js"));
    if (greet !== undefined && !greet.includes('"Hi "')) return fail("greet.js lost its greeting");
    return pass;
  },
};

const writeConfig: BenchTask = {
  id: "write-config",
  category: "file-edit",
  files: {
    "NOTES.md":
      "The service listens on port 8443. Retries: 4. The region is eu-west-2. Debug logging stays off.\n",
  },
  prompt:
    'Create config.json from the facts in NOTES.md, with exactly these keys: "port" (number), "retries" (number), "region" (string) and "debug" (boolean).',
  async check(dir) {
    const text = await readOrUndefined(join(dir, "config.json"));
    if (text === undefined) return fail("config.json is missing");
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return fail("config.json is not valid JSON");
    }
    const want = { port: 8443, retries: 4, region: "eu-west-2", debug: false };
    const got = parsed as Record<string, unknown>;
    if (Object.keys(got).sort().join(",") !== Object.keys(want).sort().join(",")) {
      return fail(`config.json has keys ${Object.keys(got).join(",")}`);
    }
    for (const [key, value] of Object.entries(want)) {
      if (got[key] !== value) return fail(`config.json ${key} is ${JSON.stringify(got[key])}`);
    }
    return pass;
  },
};

function notes(): Record<string, string> {
  const files: Record<string, string> = {};
  const topics = [
    "billing",
    "search",
    "auth",
    "uploads",
    "email",
    "exports",
    "reports",
    "webhooks",
  ];
  topics.forEach((topic, i) => {
    files[`notes/${String(i + 1).padStart(2, "0")}-${topic}.md`] =
      `# ${topic}\n\nOwner: team ${String.fromCharCode(65 + i)}.\nThe ${topic} service has no open incidents.\n`;
  });
  files["notes/06-exports.md"] =
    "# exports\n\nOwner: team F.\nIncident 2291: CSV exports cut off at 65,535 rows. The rollback code is LANTERN-58.\n";
  return files;
}

const findInNotes: BenchTask = {
  id: "find-in-notes",
  category: "research",
  files: notes(),
  prompt:
    "One of the notes in the notes/ directory describes an open incident. Which service is it, and what is its rollback code? Answer in one sentence.",
  async check(_dir, reply) {
    if (!reply.includes("LANTERN-58")) return fail("the reply does not give the rollback code");
    if (!/export/i.test(reply)) return fail("the reply does not name the exports service");
    return pass;
  },
};

function bigLog(): string {
  const lines: string[] = [];
  for (let i = 0; i < 6000; i++) {
    lines.push(
      `2026-12-01T10:${String(i % 60).padStart(2, "0")}:00Z INFO worker-${i % 17} handled job ${100000 + i} in ${(i * 7) % 300}ms`,
    );
    if (i === 4321)
      lines.push("2026-12-01T10:21:00Z FATAL worker-3 job 104321 failed with code E-7731");
  }
  return `${lines.join("\n")}\n`;
}

const findInLargeLog: BenchTask = {
  id: "find-in-large-log",
  category: "research",
  files: { "service.log": bigLog() },
  prompt: "service.log holds one FATAL line. Which job failed, and with which error code?",
  async check(_dir, reply) {
    if (!reply.includes("E-7731")) return fail("the reply does not give the error code");
    if (!reply.includes("104321")) return fail("the reply does not give the job number");
    return pass;
  },
};

const followChecklist: BenchTask = {
  id: "follow-checklist",
  category: "multi-step",
  files: {
    "input.txt": "pear\napple\nfig\napple\nkiwi\npear\nplum\n",
    "CHECKLIST.md": [
      "Do every step, in order:",
      "",
      "1. Create out/count.txt holding the number of lines in input.txt, and nothing else.",
      "2. Create out/unique.txt holding the distinct words of input.txt, sorted alphabetically, one per line.",
      "3. Create out/longest.txt holding the longest word in input.txt.",
      "4. Append the line `done: 3 files` to CHECKLIST.md.",
      "",
    ].join("\n"),
  },
  prompt: "Work through CHECKLIST.md.",
  async check(dir) {
    const count = (await readOrUndefined(join(dir, "out/count.txt")))?.trim();
    if (count !== "7") return fail(`out/count.txt is ${JSON.stringify(count)}`);
    const unique = (await readOrUndefined(join(dir, "out/unique.txt")))?.trim().split(/\r?\n/);
    if (unique?.join(",") !== "apple,fig,kiwi,pear,plum") {
      return fail(`out/unique.txt is ${JSON.stringify(unique)}`);
    }
    const longest = (await readOrUndefined(join(dir, "out/longest.txt")))?.trim();
    if (longest !== "apple") return fail(`out/longest.txt is ${JSON.stringify(longest)}`);
    const checklist = await readOrUndefined(join(dir, "CHECKLIST.md"));
    if (!checklist?.trimEnd().endsWith("done: 3 files"))
      return fail("CHECKLIST.md was not marked done");
    return pass;
  },
};

export const BENCH_TASKS: readonly BenchTask[] = [
  fixOffByOne,
  implementFromSpec,
  renameAcrossFiles,
  writeConfig,
  findInNotes,
  findInLargeLog,
  followChecklist,
];
