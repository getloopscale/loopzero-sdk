/**
 * `loopzero-sdk dev` — run the project's entry under `node --watch` with stdio
 * forwarding and graceful shutdown (T4.1, ADR D197).
 *
 * Exit codes: `2` when no entry file can be resolved; `1` when the runner cannot start; otherwise
 * the CHILD process's exit code, so a crashing agent makes `loopzero-sdk dev` exit non-zero for reasons
 * that have nothing to do with the CLI.
 *
 * Internal module, not part of the public API.
 */

import pc from "picocolors";

import { resolveEntry } from "../dev/entry-resolver.js";
import { startRunner } from "../dev/runner.js";

/** Flags for {@link runDev}. */
export interface DevOptions {
  /** Entry file. Default: `package.json` `main`, then `src/index.ts` and siblings. */
  entry?: string;
  /**
   * Env file passed to `node --env-file`, relative to cwd. Default `.env`.
   *
   * Silently skipped when the file does not exist — including a `--env` you named yourself, so a
   * typo looks exactly like "my variables are not loading".
   */
  env?: string;
  /**
   * `false` runs the entry once with no file watcher, which is what a project's `start` script
   * wants. Commander sets it from `--no-watch`. Default true.
   */
  watch?: boolean;
  /** Arguments for the entry, which reads them from `process.argv[2]` onward. */
  args?: readonly string[];
}

/**
 * The runner options for `entry`. Flags that were not given are left out, not set to `undefined`,
 * so the runner's own defaults stay in force.
 */
function runnerOptions(entry: string, opts: DevOptions): Parameters<typeof startRunner>[0] {
  return {
    entry,
    cwd: process.cwd(),
    ...(opts.env !== undefined ? { envFile: opts.env } : {}),
    ...(opts.watch === false ? { watch: false } : {}),
    ...(opts.args !== undefined && opts.args.length > 0 ? { args: opts.args } : {}),
  };
}

/**
 * Resolve the entry, spawn `node --watch` on it (plain `node` with `watch: false`), and block until
 * that child exits.
 *
 * The child inherits this process's stdio and environment, and `SIGINT`/`SIGTERM` are forwarded to
 * it as `SIGTERM` with a 5s grace period before `SIGKILL`. The TypeScript transform comes from THIS
 * package's `esbuild-wasm`, not the project's, so its version is fixed regardless of the consumer's
 * lockfile.
 *
 * @returns 2 for an unresolvable entry, 1 when the spawn fails, otherwise the child's exit code
 * (130 when it died from a signal).
 */
export async function runDev(opts: DevOptions): Promise<number> {
  let entry: string;
  try {
    entry = resolveEntry(process.cwd(), opts.entry);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const code = (err as { code?: string }).code ?? "unknown";
    process.stderr.write(`${pc.red("error:")} ${message}\n  ${pc.gray(`(code: ${code})`)}\n`);
    return code === "entry_not_found" ? 2 : 1;
  }

  process.stdout.write(
    opts.watch === false
      ? `${pc.cyan("[dev]")} running ${pc.bold(entry)}\n`
      : `${pc.cyan("[dev]")} watching ${pc.bold(entry)} — Ctrl+C to stop.\n`,
  );

  let handle: ReturnType<typeof startRunner>;
  try {
    handle = startRunner(runnerOptions(entry, opts));
  } catch (err) {
    process.stderr.write(
      `${pc.red("error:")} could not start the TypeScript runner — ${err instanceof Error ? err.message : String(err)}\n` +
        `  ${pc.gray("Hint: try `pnpm install` to repair loopzero-cli.")}\n`,
    );
    return 1;
  }

  const exitCode = await handle.exited;
  return exitCode;
}
