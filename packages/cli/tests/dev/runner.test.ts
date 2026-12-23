/**
 * T4.1 runner tests: the child `loopzero-sdk dev` starts runs real TypeScript projects.
 *
 * Every case spawns `node` with the hooks from `src/dev/ts-hooks.ts` against files written to a
 * temporary directory, and reads the outcome from the child's exit code or from a file the child
 * writes. The TypeScript cases are the ones `tsx` handled before it was replaced (#67): a `.js`
 * suffix that names a `.ts` file, enums and parameter properties, both decorator flavours, TSX,
 * `compilerOptions.paths`, CommonJS packages and JSON imports without an attribute.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { startRunner } from "../../src/dev/runner.js";

let workDir: string;
beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), "lz-runner-"));
});
afterEach(() => {
  rmSync(workDir, { recursive: true, force: true });
});

function write(relPath: string, content: string): string {
  const abs = join(workDir, relPath);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content);
  return abs;
}

const ESM_PACKAGE = JSON.stringify({ name: "fixture", type: "module" });

/** Run `entry` once (no watch) and return its exit code; the child's output is discarded. */
async function runOnce(entry: string): Promise<number> {
  return startRunner({ entry, cwd: workDir, watch: false, stdio: "ignore" }).exited;
}

/** Run an entry whose last act is writing `result.json`, and return what it wrote. */
async function runForResult(entry: string): Promise<unknown> {
  const code = await runOnce(entry);
  expect(code).toBe(0);
  return JSON.parse(readFileSync(join(workDir, "result.json"), "utf8")) as unknown;
}

const REPORT = `import { writeFileSync } from "node:fs";
export function report(value: unknown): void {
  writeFileSync("result.json", JSON.stringify(value));
}
`;

describe("startRunner (T4.1)", () => {
  it("runs a TypeScript entry and exits when it completes", async () => {
    const entry = write("noop.ts", 'const ok: string = "ok"; console.log(ok); process.exit(0);');
    expect(await runOnce(entry)).toBe(0);
  });

  it("propagates entry exit code", async () => {
    const entry = write("fail.ts", "process.exit(7);");
    expect(await runOnce(entry)).toBe(7);
  });

  it("loads .env when present", async () => {
    const entry = write(
      "env.ts",
      'if (process.env.LZ_TEST !== "yes") { console.error("env not loaded"); process.exit(1); } process.exit(0);',
    );
    write(".env", "LZ_TEST=yes\n");
    expect(await runOnce(entry)).toBe(0);
  });

  it("hands arguments after the entry to the child as process.argv[2] onward", async () => {
    write("package.json", ESM_PACKAGE);
    write("report.ts", REPORT);
    const entry = write(
      "main.ts",
      'import { report } from "./report.js";\nreport(process.argv.slice(2));\n',
    );
    const code = await startRunner({
      entry,
      cwd: workDir,
      watch: false,
      stdio: "ignore",
      args: ["one", "two words"],
    }).exited;
    expect(code).toBe(0);
    expect(JSON.parse(readFileSync(join(workDir, "result.json"), "utf8"))).toEqual([
      "one",
      "two words",
    ]);
  });

  it("EC-J: exits non-zero on a syntax error in the entry", async () => {
    // `stdio: "ignore"`: this case asserts the EXIT CODE, and with the default `inherit` the
    // transform error lands on the worker's stderr, which CI reads as a failed run even though the
    // case passes. Four validate legs were red on develop with every test green.
    const entry = write("syntax-broken.ts", "const x = ;\n");
    expect(await runOnce(entry)).not.toBe(0);
  });
});

describe("startRunner: TypeScript the dev runner accepts (#67)", () => {
  it("resolves a `.js` import to the sibling `.ts` file, with top-level await", async () => {
    write("package.json", ESM_PACKAGE);
    write("report.ts", REPORT);
    write("a.ts", "export const a: number = 41;");
    const entry = write(
      "main.ts",
      'import { a } from "./a.js";\nimport { report } from "./report.js";\nawait Promise.resolve();\nreport(a + 1);\n',
    );
    expect(await runForResult(entry)).toBe(42);
  });

  it("resolves extensionless and directory imports", async () => {
    write("package.json", ESM_PACKAGE);
    write("report.ts", REPORT);
    write("lib/index.ts", 'export const name = "lib";');
    write("b.ts", "export const b = 2;");
    const entry = write(
      "main.ts",
      'import { b } from "./b";\nimport { name } from "./lib";\nimport { report } from "./report";\nreport([b, name]);\n',
    );
    expect(await runForResult(entry)).toEqual([2, "lib"]);
  });

  it("compiles enums, namespaces and parameter properties", async () => {
    write("package.json", ESM_PACKAGE);
    write("report.ts", REPORT);
    const entry = write(
      "main.ts",
      `import { report } from "./report.js";
enum Color { Red, Green = "g" }
namespace Config { export const retries = 3; }
class Point { constructor(private readonly x: number, public y = 4) {} sum() { return this.x + this.y; } }
report([Color.Red, Color.Green, Config.retries, new Point(1).sum()]);
`,
    );
    expect(await runForResult(entry)).toEqual([0, "g", 3, 5]);
  });

  it("applies standard decorators when the tsconfig does not ask for legacy ones", async () => {
    write("package.json", ESM_PACKAGE);
    write("report.ts", REPORT);
    const entry = write(
      "main.ts",
      `import { report } from "./report.js";
function shout(fn: () => string, _ctx: ClassMethodDecoratorContext) { return function (this: unknown) { return fn.call(this).toUpperCase(); }; }
class Greeter { @shout hi() { return "hi"; } }
report(new Greeter().hi());
`,
    );
    expect(await runForResult(entry)).toBe("HI");
  });

  it("applies legacy decorators, parameter decorators included, under experimentalDecorators", async () => {
    write("package.json", ESM_PACKAGE);
    write("tsconfig.json", JSON.stringify({ compilerOptions: { experimentalDecorators: true } }));
    write("report.ts", REPORT);
    const entry = write(
      "main.ts",
      `import { report } from "./report.js";
function shout(_t: object, _k: string, desc: PropertyDescriptor) { const fn = desc.value; desc.value = function (this: unknown) { return fn.call(this).toUpperCase(); }; }
const injected: number[] = [];
function inject(_t: object, _k: string | undefined, index: number) { injected.push(index); }
class Greeter { constructor(@inject readonly name: string) {} @shout hi() { return "hi " + this.name; } }
report([new Greeter("ana").hi(), injected]);
`,
    );
    expect(await runForResult(entry)).toEqual(["HI ANA", [0]]);
  });

  it("compiles a .tsx entry with the JSX factory the tsconfig names", async () => {
    write("package.json", ESM_PACKAGE);
    write("tsconfig.json", JSON.stringify({ compilerOptions: { jsx: "react", jsxFactory: "h" } }));
    write("report.ts", REPORT);
    const entry = write(
      "main.tsx",
      `import { report } from "./report.js";
function h(tag: string, props: Record<string, unknown> | null, ...children: unknown[]) { return { tag, props, children }; }
const el = <b id="x">hello</b>;
report(el);
`,
    );
    expect(await runForResult(entry)).toEqual({
      tag: "b",
      props: { id: "x" },
      children: ["hello"],
    });
  });

  it("resolves compilerOptions.paths aliases", async () => {
    write("package.json", ESM_PACKAGE);
    write(
      "tsconfig.json",
      JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@lib/*": ["src/lib/*"] } } }),
    );
    write("src/report.ts", REPORT);
    write("src/lib/answer.ts", "export const answer = 42;");
    const entry = write(
      "src/main.ts",
      'import { answer } from "@lib/answer";\nimport { report } from "./report.js";\nreport(answer);\n',
    );
    expect(await runForResult(entry)).toBe(42);
  });

  it("runs a package without `type: module` as CommonJS, `.js` imports and __dirname included", async () => {
    write("package.json", JSON.stringify({ name: "fixture-cjs" }));
    write("report.ts", REPORT);
    write("a.ts", "export const a: number = 1;");
    const entry = write(
      "main.ts",
      'import { a } from "./a.js";\nimport { report } from "./report.js";\nreport([a, typeof __dirname]);\n',
    );
    expect(await runForResult(entry)).toEqual([1, "string"]);
  });

  it("imports JSON from ESM without an import attribute", async () => {
    write("package.json", ESM_PACKAGE);
    write("report.ts", REPORT);
    write("data.json", '{ "k": 5 }');
    const entry = write(
      "main.ts",
      'import data from "./data.json";\nimport { report } from "./report.js";\nreport(data.k);\n',
    );
    expect(await runForResult(entry)).toBe(5);
  });
});

describe("startRunner: watch mode", () => {
  it("restarts the entry when a file it imports changes", async () => {
    write("package.json", ESM_PACKAGE);
    write("dep.ts", 'export const value: string = "one";');
    const log = join(workDir, "runs.log");
    const entry = write(
      "main.ts",
      `import { appendFileSync } from "node:fs";
import { value } from "./dep.js";
appendFileSync(${JSON.stringify(log)}, value + "\\n");
setInterval(() => {}, 1000);
`,
    );
    const handle = startRunner({ entry, cwd: workDir, stdio: "ignore" });
    try {
      const runs = (): string[] =>
        existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
      await vi.waitFor(() => expect(runs()).toEqual(["one"]), { timeout: 20_000, interval: 50 });
      // `node --watch` starts watching dep.ts only once the child reports it loaded, over IPC, so a
      // write right after the first run can land before the watch exists and never restart anything
      // (#204: 4 of 80 writes within 5 ms were lost under CPU load, 0 of 80 after 300 ms). Nothing
      // tells the test when the watch is armed, so the write is repeated until a restart shows it.
      await vi.waitFor(
        () => {
          if (!runs().includes("two")) write("dep.ts", 'export const value: string = "two";');
          expect(runs()).toContain("two");
        },
        { timeout: 20_000, interval: 250 },
      );
      const [first, ...restarts] = runs();
      expect(first).toBe("one");
      expect(new Set(restarts)).toEqual(new Set(["two"]));
    } finally {
      handle.child.kill("SIGTERM");
      await handle.exited;
    }
  });
});

describe("startRunner on SIGINT or SIGTERM", () => {
  // A case that times out never reaches its own `finally`, so the fixture processes are recorded
  // here and killed after every case.
  const spawned: number[] = [];
  afterEach(() => {
    for (const pid of spawned.splice(0)) if (isAlive(pid)) process.kill(pid, "SIGKILL");
  });

  /** An entry that writes its pid, then ignores SIGTERM and keeps running. */
  const STUBBORN = `import { writeFileSync } from "node:fs";
writeFileSync("app.pid", String(process.pid));
process.on("SIGTERM", () => {});
setInterval(() => {}, 1000);
`;

  function isAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  async function appPid(): Promise<number> {
    const file = join(workDir, "app.pid");
    await vi.waitFor(() => expect(existsSync(file)).toBe(true), { timeout: 20_000, interval: 50 });
    return Number(readFileSync(file, "utf8"));
  }

  /** Signals `loopzero-sdk dev` gets on Ctrl+C reach the runner as this event. */
  async function stopLikeCtrlC(watch: boolean): Promise<{ app: number; elapsed: number }> {
    const entry = write("stubborn.mjs", STUBBORN);
    const handle = startRunner({ entry, cwd: workDir, watch, stdio: "ignore" });
    if (handle.child.pid !== undefined) spawned.push(handle.child.pid);
    const app = await appPid();
    spawned.push(app);
    const started = Date.now();
    process.emit("SIGTERM");
    await handle.exited;
    return { app, elapsed: Date.now() - started };
  }

  it("kills an entry that ignores SIGTERM 5 seconds later", async () => {
    const { app, elapsed } = await stopLikeCtrlC(false);

    expect(isAlive(app)).toBe(false);
    expect(elapsed).toBeGreaterThanOrEqual(4_500);
  }, 30_000);

  it("kills the app under --watch too, not only the watch supervisor", async () => {
    const { app } = await stopLikeCtrlC(true);

    await vi.waitFor(() => expect(isAlive(app)).toBe(false), { timeout: 2_000, interval: 50 });
  }, 30_000);

  it("lets an entry that handles SIGTERM exit on its own", async () => {
    const entry = write(
      "graceful.mjs",
      `import { writeFileSync } from "node:fs";
process.on("SIGTERM", () => { writeFileSync("stopped", "yes"); process.exit(0); });
writeFileSync("app.pid", String(process.pid));
setInterval(() => {}, 1000);
`,
    );
    const handle = startRunner({ entry, cwd: workDir, watch: false, stdio: "ignore" });
    spawned.push(await appPid());
    const started = Date.now();

    process.emit("SIGTERM");

    expect(await handle.exited).toBe(0);
    expect(Date.now() - started).toBeLessThan(4_500);
    expect(readFileSync(join(workDir, "stopped"), "utf8")).toBe("yes");
  }, 30_000);
});
