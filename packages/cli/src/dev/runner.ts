/**
 * Run the resolved entry under `node --watch` with the TypeScript hooks from `ts-hooks.ts`
 * (T4.1, ADR D197; tsx was replaced in #67).
 *
 * Internal module, not part of the public API.
 */

import { type ChildProcess, spawn } from "node:child_process";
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
 * and `SIGKILL` it 5s later. They are removed when the child exits, so a process that runs several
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

  // Forward SIGINT / SIGTERM gracefully. Give child 5s to clean up, then
  // SIGKILL.
  let killTimer: NodeJS.Timeout | undefined;
  const forward = (sig: NodeJS.Signals): void => {
    if (child.killed) return;
    child.kill(sig);
    killTimer = setTimeout(() => {
      if (!child.killed) child.kill("SIGKILL");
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
