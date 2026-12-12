/**
 * The stdio transport of the Muse Code provider: finds the `muse` binary on `PATH` without letting
 * `spawn` search it, starts `muse serve --no-session-log`, and turns its stdout into a stream of
 * JSON-RPC lines. The protocol spoken over it lives in `muse-protocol.ts`, the client in `muse.ts`.
 *
 * Internal module, not part of the public API.
 */

import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

import { ConfigurationError } from "../../errors.js";

/** A JSON-RPC 2.0 message the SDK writes to `muse serve`. */
export type MuseOutboundMessage =
  | { jsonrpc: "2.0"; id: number; method: string; params?: Record<string, unknown> }
  | { jsonrpc: "2.0"; method: string; params?: Record<string, unknown> }
  | { jsonrpc: "2.0"; id: number | string; result: Record<string, unknown> };

/** One open `muse serve` connection. `lines` yields each stdout line as Muse wrote it. */
export interface MuseSession {
  send(message: MuseOutboundMessage): void;
  readonly lines: AsyncIterable<string>;
  close(): void;
}

/** Opens connections to Muse. Rejects with `muse_not_installed` when `muse` is absent. */
export interface MuseTransport {
  open(signal: AbortSignal): Promise<MuseSession>;
}

function notInstalled(cause?: unknown): ConfigurationError {
  return new ConfigurationError(
    "The Muse Code CLI (`muse`) was not found on PATH. Install it and sign in, then retry a `meta/*` model.",
    { code: "muse_not_installed", cause },
  );
}

/** An async queue of stdout lines, fed by the child process. */
class LineQueue {
  private readonly items: string[] = [];
  private wake: (() => void) | undefined;
  private done = false;

  push(lines: string[]): void {
    this.items.push(...lines);
    this.wake?.();
  }

  end(): void {
    this.done = true;
    this.wake?.();
  }

  async *drain(): AsyncGenerator<string, void, void> {
    for (;;) {
      const next = this.items.shift();
      if (next !== undefined) {
        yield next;
      } else if (this.done) {
        return;
      } else {
        await new Promise<void>((r) => {
          this.wake = r;
        });
      }
    }
  }
}

function attachSession(child: ReturnType<typeof spawn>): MuseSession {
  const queue = new LineQueue();
  let buf = "";
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    const lines = (buf + chunk).split("\n");
    buf = lines.pop() ?? "";
    queue.push(lines.map((l) => l.trim()).filter((l) => l.length > 0));
  });
  child.once("close", () => {
    if (buf.trim().length > 0) queue.push([buf.trim()]);
    queue.end();
  });
  // A child that already exited makes the write fail with EPIPE; without a listener that is an
  // uncaught exception. End the stream instead so the turn fails with the typed error.
  child.stdin?.on("error", () => queue.end());
  return {
    send: (m) => {
      if (child.stdin?.writable !== true) {
        queue.end();
        return;
      }
      child.stdin.write(`${JSON.stringify(m)}\n`);
    },
    close: () => {
      child.stdin?.end();
      child.kill();
    },
    lines: { [Symbol.asyncIterator]: () => queue.drain() },
  };
}

function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves `command` to an absolute executable path so `spawn` never searches `PATH` itself.
 * Only absolute `PATH` entries are considered; relative and empty ones (which would resolve against
 * the working directory) are ignored. Returns `undefined` when nothing matches.
 */
export function resolveMuseBinary(
  command: string,
  pathEnv: string | undefined = process.env.PATH,
): string | undefined {
  if (isAbsolute(command)) return isExecutableFile(command) ? command : undefined;
  for (const dir of (pathEnv ?? "").split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    const candidate = join(dir, command);
    if (isExecutableFile(candidate)) return candidate;
  }
  return undefined;
}

/**
 * Default transport: spawns `muse serve --no-session-log` and speaks JSON-RPC lines on stdio.
 * `extraServeArgs` reaches only tests and the live suite (for example `--provider echo`).
 */
export function createStdioMuseTransport(
  command = "muse",
  extraServeArgs: readonly string[] = [],
): MuseTransport {
  return {
    open(signal) {
      return new Promise<MuseSession>((resolve, reject) => {
        const binary = resolveMuseBinary(command);
        if (binary === undefined) {
          reject(notInstalled());
          return;
        }
        const child = spawn(binary, ["serve", "--no-session-log", ...extraServeArgs], {
          stdio: ["pipe", "pipe", "ignore"],
          signal,
        });
        child.once("error", (err: NodeJS.ErrnoException) => {
          reject(err.code === "ENOENT" ? notInstalled(err) : err);
        });
        child.once("spawn", () => resolve(attachSession(child)));
      });
    },
  };
}
