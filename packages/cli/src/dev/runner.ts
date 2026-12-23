/**
 * Run the resolved entry under `node --watch` with the TypeScript hooks from `ts-hooks.ts`
 * (T4.1, ADR D197; tsx was replaced in #67).
 *
 * Internal module, not part of the public API.
 */

import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** Input for {@link startRunner}. */
interface RunnerOptions {
  /** Absolute path to the file the child runs. */
  entry: string;
  /** Working directory for the child, and the root `envFile` is resolved against. */
  cwd: string;
  /**
   * Env file passed to `node --env-file`, relative to `cwd`. Default `.env`.
   *
   * The flag is only added when the file EXISTS — a missing one (including a misspelled explicit
   * name) is skipped silently, so the child starts without those variables and nothing says so.
   */
  envFile?: string;
  /** Arguments after the entry, so the child reads them from `process.argv[2]` onward. */
  args?: readonly string[];
  /** Pass `--watch` to node. Default true (production). Tests use false. */
  watch?: boolean;
  /**
   * How the child's streams are wired. Default `"inherit"` — `loopzero-sdk dev` MUST show the child's
   * output, which is most of what the command is for.
   *
   * A test asserting the child's EXIT CODE does not want its output: with `inherit`, a deliberately
   * broken entry file makes the child print a transform error onto the test worker's stderr, and CI reads
   * that as a failed run even though the case passed. Measured on `develop`: four validate legs red
   * with every test green.
   */
  stdio?: "inherit" | "ignore";
}

/** `exited` resolves with the child's exit code, or `130` when it was killed by a signal. It never rejects. */
interface RunnerHandle {
  child: ChildProcess;
  exited: Promise<number>;
}

/**
 * Locate the hooks module next to this one. The runner is bundled into `dist/index.js` and into
 * `dist/bin/loopzero-sdk.js`, while the hooks are their own entry at `dist/dev/ts-hooks.js`; under
 * the test suite this file runs from `src/dev/`, next to `ts-hooks.ts`.
 *
 * @throws Error with code `runner_hooks_missing` when no candidate exists, which means the package
 * was built or installed without its `dist/dev/` directory.
 */
function resolveHooksModule(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(here, "ts-hooks.ts"),
    join(here, "dev", "ts-hooks.js"),
    join(here, "..", "dev", "ts-hooks.js"),
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (found === undefined) {
    const err = new Error(
      `loopzero-cli is missing its TypeScript hooks module (looked for ${candidates.join(", ")}).`,
    ) as Error & { code?: string };
    err.code = "runner_hooks_missing";
    throw err;
  }
  return found;
}

/**
 * Spawn `node` on `opts.entry`, with the TypeScript hooks imported first, and return the child plus
 * a promise for its exit code.
 *
 * Returns immediately — the caller awaits `exited`. The child gets this process's `env` verbatim and
 * `stdio` per `opts.stdio` (default `"inherit"`).
 *
 * Installs `SIGINT`/`SIGTERM` listeners on the CURRENT process that forward `SIGTERM` to the child
 * and, if it is still running 5s later, `SIGKILL` it with every process under it (the app, under
 * `--watch`). They are removed when the child exits, so a process that runs several
 * children in turn does not accumulate them.
 *
 * @throws the `runner_hooks_missing` error of {@link resolveHooksModule} — `loopzero-sdk dev` turns
 * that into exit 1 with a "run pnpm install" hint.
 */
export function startRunner(opts: RunnerOptions): RunnerHandle {
  const hooks = pathToFileURL(resolveHooksModule()).href;
  const nodeArgs: string[] = ["--enable-source-maps", "--import", hooks];
  if (opts.watch !== false) nodeArgs.push("--watch");
  const envFile = opts.envFile ?? ".env";
  const envFileAbs = join(opts.cwd, envFile);
  if (existsSync(envFileAbs)) {
    nodeArgs.push("--env-file", envFile);
  }
  nodeArgs.push(opts.entry, ...(opts.args ?? []));

  const child = spawn(process.execPath, nodeArgs, {
    cwd: opts.cwd,
    stdio: opts.stdio ?? "inherit",
    env: process.env,
  });

  const exited = new Promise<number>((resolve) => {
    child.on("exit", (code, signal) => {
      resolve(code ?? (signal !== null ? 130 : 0));
    });
  });

  // Forward SIGINT / SIGTERM gracefully. Give the child 5s to clean up, then SIGKILL the whole tree.
  // `child.killed` only says a signal was sent, so whether the child is gone comes from its exit state.
  let killTimer: NodeJS.Timeout | undefined;
  const running = (): boolean => child.exitCode === null && child.signalCode === null;
  const forward = (sig: NodeJS.Signals): void => {
    if (killTimer !== undefined || !running()) return;
    child.kill(sig);
    killTimer = setTimeout(() => {
      if (running()) killTree(child);
    }, 5000);
    killTimer.unref();
  };
  const onSignal = (): void => forward("SIGTERM");
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  // Once the child is gone there is nothing to forward to or kill.
  child.on("exit", () => {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    if (killTimer !== undefined) clearTimeout(killTimer);
  });

  return { child, exited };
}

/**
 * SIGKILL the child and every process under it. Under `node --watch` the child is the watch
 * supervisor and the app is its child, so killing the child alone would leave the app running
 * (#231). The supervisor waits for an app that ignores SIGTERM, so the tree is still whole here.
 */
function killTree(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
    return;
  }
  for (const target of [pid, ...descendantsOf(pid)]) {
    try {
      process.kill(target, "SIGKILL");
    } catch (error) {
      // ESRCH: it exited between the listing and the kill, which is the outcome wanted.
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  }
}

/** The pids under `root`, from `ps`, children before grandchildren. */
function descendantsOf(root: number): number[] {
  const children = new Map<number, number[]>();
  for (const line of execFileSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" }).split(
    "\n",
  )) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (pid === undefined || ppid === undefined || Number.isNaN(pid) || Number.isNaN(ppid))
      continue;
    children.set(ppid, [...(children.get(ppid) ?? []), pid]);
  }
  const found: number[] = [];
  const queue = [root];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    for (const pid of children.get(next) ?? []) {
      found.push(pid);
      queue.push(pid);
    }
  }
  return found;
}
