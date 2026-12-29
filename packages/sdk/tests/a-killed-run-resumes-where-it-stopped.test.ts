/**
 * A run whose process is killed mid-turn keeps the steps it finished, and another process picks it
 * up from there once its lease ends.
 *
 * Each case starts an agent in a child process against a loopback Anthropic stub, kills the child
 * with SIGKILL at a known point of a four-step turn, and reads what the session store kept.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Agent, createFileAgentRunLeases, recoverAgentRuns } from "../src/index.js";
import {
  blockStop,
  messageStart,
  messageStop,
  textBlockStart,
  textDelta,
  toolBlockStart,
  toolInputDelta,
} from "./helpers/anthropic-sse.js";
import { removeTempDirRobust } from "./helpers/temp-workspace.js";

const here = dirname(fileURLToPath(import.meta.url));
const sdkSrc = resolve(here, "../src/index.ts");
// tsx loaded into the child's own node process: the `tsx` binary runs the script in a second
// process, which a SIGKILL sent to the first one leaves running.
const tsxLoader = pathToFileURL(resolve(here, "../../../node_modules/tsx/dist/loader.mjs")).href;

interface StubRequest {
  messages: Array<{ role: string; content: unknown }>;
}

/** How many tool results the request carries: the step the model is asked to take next, minus one. */
function toolResultsIn(request: StubRequest): string[] {
  const out: string[] = [];
  for (const m of request.messages) {
    if (!Array.isArray(m.content)) continue;
    for (const block of m.content as Array<{ type: string; content?: unknown }>) {
      if (block.type === "tool_result") out.push(JSON.stringify(block.content));
    }
  }
  return out;
}

/** Step n (1 to 3) calls `count` with n; step 4 answers in text. */
function reply(step: number): string {
  if (step <= 3) {
    return (
      messageStart() +
      toolBlockStart(`tu-${step}`, "count") +
      toolInputDelta(JSON.stringify({ n: step })) +
      blockStop() +
      messageStop("tool_use")
    );
  }
  return (
    messageStart() + textBlockStart() + textDelta("counted to three") + blockStop() + messageStop()
  );
}

let server: Server;
let baseUrl = "";
let home = "";
let cwd = "";
/** A request the stub holds without answering, and what it calls when one arrives. */
let holdAtStep = 0;
let onHeld: () => void = () => undefined;
const requests: StubRequest[] = [];
const children: ChildProcess[] = [];
const startCwd = process.cwd();

beforeEach(async () => {
  requests.length = 0;
  holdAtStep = 0;
  home = mkdtempSync(join(tmpdir(), "lz-killed-run-home-"));
  cwd = mkdtempSync(join(tmpdir(), "lz-killed-run-cwd-"));
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const request = JSON.parse(Buffer.concat(chunks).toString()) as StubRequest;
    requests.push(request);
    const step = toolResultsIn(request).length + 1;
    if (process.env.DEBUG_KILLED_RUN)
      process.stderr.write(`stub step ${String(step)} hold ${String(holdAtStep)}\n`);
    if (step === holdAtStep) {
      onHeld();
      return;
    }
    res.setHeader("content-type", "text/event-stream");
    res.end(reply(step));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // The registry `Agent.transcript` reads is the one of the process's cwd: the child's.
  process.chdir(cwd);
  process.env.LOOPZERO_HOME = home;
  process.env.ANTHROPIC_API_KEY = "sk-stub";
  process.env.ANTHROPIC_API_BASE_URL = baseUrl;
});

afterEach(async () => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  process.chdir(startCwd);
  delete process.env.LOOPZERO_HOME;
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_BASE_URL;
  await removeTempDirRobust(home);
  await removeTempDirRobust(cwd);
});

/** The agent the child runs: one `count` tool that logs each call it runs. */
function agentSource(options: { idempotent: boolean; blockAtStep?: number }): string {
  return `
    import { appendFileSync } from "node:fs";
    import * as sdk from ${JSON.stringify(sdkSrc)};
    export const ranLog = ${JSON.stringify(join(cwd, "ran.log"))};
    export function openAgent(agentId) {
      const options = {
        apiKey: "sk-stub",
        model: { id: "claude-sonnet-4-6" },
        providers: { routes: [{ capability: "chat", provider: "anthropic" }] },
        local: { cwd: ${JSON.stringify(cwd)} },
        runLeases: sdk.createFileAgentRunLeases?.(${JSON.stringify(join(home, "leases"))}),
        runLeaseMs: 1000,
        tools: [{
          name: "count",
          description: "Count one more",
          idempotent: ${options.idempotent},
          inputSchema: { type: "object", properties: { n: { type: "number" } } },
          handler: async (input) => {
            appendFileSync(ranLog, "ran " + input.n + "\\n");
            if (input.n === ${options.blockAtStep ?? 0}) {
              process.stdout.write("in-flight\\n");
              await new Promise(() => undefined);
            }
            return "counted " + input.n;
          },
        }],
      };
      return agentId === undefined ? sdk.Agent.create(options) : sdk.Agent.resume(agentId, options);
    }
  `;
}

/** Start the turn in a child process; resolves with the agent id once the child has it. */
function startTurn(
  agentFile: string,
  { afterTurn = "" } = {},
): Promise<{ child: ChildProcess; agentId: string }> {
  const script = join(cwd, "turn.mts");
  writeFileSync(
    script,
    `
      import { openAgent } from ${JSON.stringify(agentFile)};
      const agent = await openAgent(undefined);
      process.stdout.write("agent " + agent.agentId + "\\n");
      const run = await agent.send("count to three");
      const result = await run.wait();
      process.stdout.write("finished " + result.status + " " + JSON.stringify(result.error ?? null) + "\\n");
      ${afterTurn}
    `,
  );
  const child = spawn(process.execPath, ["--import", tsxLoader, script], {
    cwd,
    env: childEnv(),
    stdio: ["ignore", "pipe", "inherit"],
  });
  children.push(child);
  return new Promise((resolveStart, reject) => {
    let out = "";
    child.on("error", reject);
    child.on("exit", (code) =>
      reject(new Error(`the turn's process exited ${code} early: ${out}`)),
    );
    child.stdout?.on("data", (chunk: Buffer) => {
      out += chunk.toString("utf8");
      if (process.env.DEBUG_KILLED_RUN) process.stderr.write(chunk);
      const match = /agent (\S+)\n/.exec(out);
      if (match?.[1] !== undefined) resolveStart({ child, agentId: match[1] });
    });
  });
}

/** The parent's environment without any other provider's key, so the child talks to the stub only. */
function childEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of [
    "OPENAI_API_KEY",
    "OPENROUTER_API_KEY",
    "LOOPZERO_API_KEY",
    "GEMINI_API_KEY",
  ]) {
    delete env[key];
  }
  return env;
}

function writeAgentFile(options: { idempotent: boolean; blockAtStep?: number }): string {
  const file = join(cwd, "agent.mts");
  writeFileSync(file, agentSource(options));
  return file;
}

async function killWhenHeld(child: ChildProcess, step: number): Promise<void> {
  holdAtStep = step;
  await new Promise<void>((r) => {
    onHeld = r;
  });
  await killNow(child);
}

async function killNow(child: ChildProcess): Promise<void> {
  // The early-exit rejection of `startTurn` no longer applies: this exit is the one asked for.
  child.removeAllListeners("exit");
  const exited = new Promise<void>((r) => child.once("exit", () => r()));
  child.kill("SIGKILL");
  await exited;
}

function toolResultsOf(messages: Awaited<ReturnType<typeof Agent.transcript>>): string[] {
  return messages.flatMap((m) =>
    m.role === "user"
      ? (m.parts ?? []).flatMap((p) =>
          p.type === "tool_result" ? [String((p as { content?: unknown }).content ?? "")] : [],
        )
      : [],
  );
}

describe("a run killed in the middle of a turn", () => {
  it("keeps the steps it finished in the session", async () => {
    const { child, agentId } = await startTurn(writeAgentFile({ idempotent: false }));
    await killWhenHeld(child, 3);

    const text = JSON.stringify(await Agent.transcript(agentId));
    expect(text).toContain("count to three");
    expect(text).toContain("counted 1");
    expect(text).toContain("counted 2");
  });

  it("resumes at step three in another process and finishes", async () => {
    const agentFile = writeAgentFile({ idempotent: false });
    const { child, agentId } = await startTurn(agentFile);
    await killWhenHeld(child, 3);
    holdAtStep = 0;

    const sdk = (await import("../src/index.js")) as Record<string, unknown>;
    const recover = sdk.recoverAgentRuns as (options: unknown) => Promise<unknown>;
    expect(typeof recover).toBe("function");
    const { openAgent } = (await import(agentFile)) as {
      openAgent: (id: string) => Promise<Awaited<ReturnType<typeof Agent.create>>>;
    };
    const leases = (sdk.createFileAgentRunLeases as (dir: string) => unknown)(join(home, "leases"));
    await new Promise((r) => setTimeout(r, 1100));
    const recovered = (await recover({
      leases,
      open: (run: { agentId: string }) => openAgent(run.agentId),
    })) as Array<{
      agentId: string;
      status: string;
    }>;

    expect(recovered).toEqual([{ agentId, runId: expect.any(String), status: "finished" }]);
    expect(readFileSync(join(cwd, "ran.log"), "utf8")).toBe("ran 1\nran 2\nran 3\n");
    const last = requests.at(-1) as StubRequest;
    expect(toolResultsIn(last).map((r) => JSON.parse(r) as unknown)).toEqual([
      "counted 1",
      "counted 2",
      "counted 3",
    ]);
    expect(JSON.stringify(await Agent.transcript(agentId))).toContain("counted to three");
  });

  it("does not run a tool again that was running when the process died", async () => {
    const agentFile = writeAgentFile({ idempotent: false, blockAtStep: 2 });
    const { child, agentId } = await startTurn(agentFile);
    await new Promise<void>((r) => {
      child.stdout?.on("data", (chunk: Buffer) => {
        if (chunk.toString("utf8").includes("in-flight")) r();
      });
    });
    await killNow(child);

    const sdk = (await import("../src/index.js")) as Record<string, unknown>;
    const recover = sdk.recoverAgentRuns as (options: unknown) => Promise<unknown>;
    expect(typeof recover).toBe("function");
    const { openAgent } = (await import(agentFile)) as {
      openAgent: (id: string) => Promise<Awaited<ReturnType<typeof Agent.create>>>;
    };
    const leases = (sdk.createFileAgentRunLeases as (dir: string) => unknown)(join(home, "leases"));
    await new Promise((r) => setTimeout(r, 1100));
    await recover({ leases, open: (run: { agentId: string }) => openAgent(run.agentId) });

    expect(readFileSync(join(cwd, "ran.log"), "utf8")).toBe("ran 1\nran 2\nran 3\n");
    const results = toolResultsOf(await Agent.transcript(agentId)).join("\n");
    expect(results).toContain("interrupted by a restart");
  });

  it("runs an idempotent tool again that was running when the process died", async () => {
    const agentFile = writeAgentFile({ idempotent: true, blockAtStep: 2 });
    const { child } = await startTurn(agentFile);
    await new Promise<void>((r) => {
      child.stdout?.on("data", (chunk: Buffer) => {
        if (chunk.toString("utf8").includes("in-flight")) r();
      });
    });
    await killNow(child);
    // The re-run must not block: the next process's tool is the same code with no step to block at.
    writeAgentFile({ idempotent: true });

    const sdk = (await import("../src/index.js")) as Record<string, unknown>;
    const recover = sdk.recoverAgentRuns as (options: unknown) => Promise<unknown>;
    expect(typeof recover).toBe("function");
    const { openAgent } = (await import(`${agentFile}?again`)) as {
      openAgent: (id: string) => Promise<Awaited<ReturnType<typeof Agent.create>>>;
    };
    const leases = (sdk.createFileAgentRunLeases as (dir: string) => unknown)(join(home, "leases"));
    await new Promise((r) => setTimeout(r, 1100));
    await recover({ leases, open: (run: { agentId: string }) => openAgent(run.agentId) });

    expect(readFileSync(join(cwd, "ran.log"), "utf8")).toBe("ran 1\nran 2\nran 2\nran 3\n");
  });

  it("lets a plain send go on after a turn died running a tool, without the unanswered call", async () => {
    const agentFile = writeAgentFile({ idempotent: false, blockAtStep: 2 });
    const { child, agentId } = await startTurn(agentFile);
    await new Promise<void>((r) => {
      child.stdout?.on("data", (chunk: Buffer) => {
        if (chunk.toString("utf8").includes("in-flight")) r();
      });
    });
    await killNow(child);
    writeAgentFile({ idempotent: false });
    const { openAgent } = (await import(`${agentFile}?plain`)) as {
      openAgent: (id: string) => Promise<Awaited<ReturnType<typeof Agent.create>>>;
    };
    requests.length = 0;

    const agent = await openAgent(agentId);
    await new Promise((r) => setTimeout(r, 1100));
    const result = await (await agent.send("go on")).wait();

    expect(result.status).toBe("finished");
    const first = JSON.stringify(requests[0]?.messages ?? []);
    expect(first).toContain("tu-1");
    expect(first).not.toContain("tu-2");
  });

  /** A turn that stops at an approval, is approved, and dies while the approved call runs. */
  async function killAfterApproval(idempotent: boolean) {
    const agentFile = join(cwd, "agent.mts");
    const gated = (block: boolean) =>
      agentSource({ idempotent, blockAtStep: block ? 1 : 0 }).replace(
        "tools: [{",
        `plugins: [sdk.PermissionPlugin.create(new sdk.PermissionEngine([]), {
          canUseTool: (_tool, input) =>
            input.n === 1 ? { behavior: "defer", reason: "ask the owner" } : { behavior: "allow" },
        })],
        tools: [{`,
      );
    writeFileSync(agentFile, gated(true));
    const { child, agentId } = await startTurn(agentFile, {
      afterTurn: `await (await agent.send("", { toolDecisions: [{ toolUseId: "tu-1", behavior: "allow" }] })).wait();`,
    });
    let output = "";
    await new Promise<void>((r) => {
      child.stdout?.on("data", (chunk: Buffer) => {
        output += chunk.toString("utf8");
        if (output.includes("in-flight")) r();
      });
    });
    await killNow(child);
    writeFileSync(agentFile, gated(false));

    const { openAgent } = (await import(`${agentFile}?approved-${idempotent}`)) as {
      openAgent: (id: string) => Promise<Awaited<ReturnType<typeof Agent.create>>>;
    };
    await new Promise((r) => setTimeout(r, 1100));
    const recovered = await recoverAgentRuns({
      leases: createFileAgentRunLeases(join(home, "leases")),
      open: (run) => openAgent(run.agentId),
    });
    return {
      statuses: recovered.map((one) => one.status),
      ran: readFileSync(join(cwd, "ran.log"), "utf8"),
      deferred: output.includes("finished deferred"),
      results: toolResultsOf(await Agent.transcript(agentId)).join("\n"),
    };
  }

  it("runs an idempotent call again that was approved before the process died", async () => {
    const { deferred, statuses, ran } = await killAfterApproval(true);
    expect(deferred).toBe(true);
    expect(statuses).toEqual(["finished"]);
    expect(ran).toBe("ran 1\nran 1\nran 2\nran 3\n");
  });

  it("does not run any other approved call twice, and tells the model it was cut", async () => {
    const { deferred, statuses, ran, results } = await killAfterApproval(false);
    expect(deferred).toBe(true);
    expect(statuses).toEqual(["finished"]);
    expect(ran).toBe("ran 1\nran 2\nran 3\n");
    expect(results).toContain("interrupted by a restart");
  });
});
