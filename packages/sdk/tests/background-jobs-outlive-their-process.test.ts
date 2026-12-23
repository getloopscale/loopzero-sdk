/**
 * getloopscale/loopzero-sdk#215: a background job whose process dies, or that ended while no process
 * served its session, still reaches the session once a process starts again.
 *
 * Each case runs the agent in child processes against the scripted model server, with the file job
 * store and the default file session store, and reads what the session kept.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Agent, createFileBackgroundJobStore } from "../src/index.js";
import { type ScriptedModelServer, startScriptedModelServer } from "../src/testing/index.js";
import { removeTempDirRobust } from "./helpers/temp-workspace.js";

const here = dirname(fileURLToPath(import.meta.url));
const sdkSrc = resolve(here, "../src/index.ts");
// tsx loaded into the child's own node process, so a SIGKILL reaches the process that runs the job.
const tsxLoader = pathToFileURL(resolve(here, "../../../node_modules/tsx/dist/loader.mjs")).href;

const STALE_MS = 600;

let home = "";
let cwd = "";
let server: ScriptedModelServer | undefined;
const children: ChildProcess[] = [];
const startCwd = process.cwd();

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "lz-bg-jobs-home-"));
  cwd = mkdtempSync(join(tmpdir(), "lz-bg-jobs-cwd-"));
  // `Agent.transcript` reads the registry of the process's cwd and home: the children's.
  process.chdir(cwd);
  process.env.LOOPZERO_HOME = home;
});

afterEach(async () => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  await server?.close();
  server = undefined;
  process.chdir(startCwd);
  delete process.env.LOOPZERO_HOME;
  await removeTempDirRobust(home);
  await removeTempDirRobust(cwd);
});

function jobsDir(): string {
  return join(home, "background-jobs");
}

/** The agent every child opens: one background `render` tool that never returns. */
function writeAgentFile(model: ScriptedModelServer["model"]): string {
  const file = join(cwd, "agent.mts");
  writeFileSync(
    file,
    `
      import * as sdk from ${JSON.stringify(sdkSrc)};
      export const store = sdk.createFileBackgroundJobStore(${JSON.stringify(jobsDir())});
      export function openAgent(agentId) {
        const options = {
          apiKey: "local",
          model: ${JSON.stringify(model)},
          local: { cwd: ${JSON.stringify(cwd)} },
          backgroundJobs: { store, heartbeatMs: 100, staleMs: ${STALE_MS} },
          tools: [{
            name: "render",
            description: "Render the video",
            background: true,
            inputSchema: { type: "object", properties: {} },
            handler: async () => {
              process.stdout.write("rendering\\n");
              await new Promise(() => undefined);
            },
          }],
        };
        return agentId === undefined ? sdk.Agent.create(options) : sdk.Agent.resume(agentId, options);
      }
    `,
  );
  return file;
}

/** The parent's environment without any provider key, so the children talk to the stub only. */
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

/** Run `source` in a child; resolves on the first stdout line matching `until`, or on exit. */
function runChild(
  name: string,
  source: string,
  until?: RegExp,
): { child: ChildProcess; output: Promise<string> } {
  const script = join(cwd, `${name}.mts`);
  writeFileSync(script, source);
  const child = spawn(process.execPath, ["--import", tsxLoader, script], {
    cwd,
    env: childEnv(),
    stdio: ["ignore", "pipe", "inherit"],
  });
  children.push(child);
  const output = new Promise<string>((resolveOutput, reject) => {
    let out = "";
    child.on("error", reject);
    child.stdout?.on("data", (chunk: Buffer) => {
      out += chunk.toString("utf8");
      if (until?.test(out) === true) resolveOutput(out);
    });
    child.on("exit", (code) => {
      if (until === undefined && code === 0) resolveOutput(out);
      else reject(new Error(`${name} exited ${String(code)} before it was done: ${out}`));
    });
  });
  return { child, output };
}

async function killNow(child: ChildProcess): Promise<void> {
  child.removeAllListeners("exit");
  const exited = new Promise<void>((r) => child.once("exit", () => r()));
  child.kill("SIGKILL");
  await exited;
}

/** A child that recovers the jobs once, prints what it did, and disposes what it opened. */
function recoverySource(agentFile: string): string {
  return `
    import * as sdk from ${JSON.stringify(sdkSrc)};
    import { openAgent, store } from ${JSON.stringify(agentFile)};
    const opened = [];
    const recovered = await sdk.recoverBackgroundJobs({
      store,
      staleMs: ${STALE_MS},
      open: async (id) => {
        const agent = await openAgent(id);
        opened.push(agent);
        return agent;
      },
    });
    for (const agent of opened) await agent.dispose();
    process.stdout.write("recovered " + JSON.stringify(recovered) + "\\n");
  `;
}

function notificationsIn(
  messages: Awaited<ReturnType<typeof Agent.transcript>>,
  marker: string,
): number {
  return messages.filter((m) => m.role === "user" && JSON.stringify(m).includes(marker)).length;
}

describe("a background job whose process is killed", () => {
  it("is reported to the session as failed with background_job_interrupted after a restart", async () => {
    server = await startScriptedModelServer({
      steps: [
        { toolCalls: [{ name: "render", input: {}, id: "c1" }] },
        { text: "Rendering started." },
        { text: "The render was lost when the process stopped." },
      ],
    });
    const agentFile = writeAgentFile(server.model);
    const turn = runChild(
      "turn",
      `
        import { openAgent } from ${JSON.stringify(agentFile)};
        const agent = await openAgent(undefined);
        process.stdout.write("agent " + agent.agentId + "\\n");
        await (await agent.send("render the video")).wait();
        process.stdout.write("answered\\n");
      `,
      /answered\n/,
    );
    const out = await turn.output;
    const agentId = /agent (\S+)\n/.exec(out)?.[1] ?? "";
    await killNow(turn.child);
    const [job] = await createFileBackgroundJobStore(jobsDir()).list(agentId);
    expect(job?.state).toBe("running");
    // Past the stale window, the dead process's heartbeat no longer counts.
    await new Promise((r) => setTimeout(r, STALE_MS + 200));

    const recovery = runChild("recover", recoverySource(agentFile));
    const recovered = await recovery.output;

    expect(recovered).toContain(`"interrupted":["${job?.jobId}"]`);
    const settled = await createFileBackgroundJobStore(jobsDir()).get(agentId, job?.jobId ?? "");
    expect(settled?.error?.code).toBe("background_job_interrupted");
    expect(settled?.deliveredAt).toBeTypeOf("number");
    const messages = await Agent.transcript(agentId);
    expect(notificationsIn(messages, "background_job_interrupted")).toBe(1);
    expect(JSON.stringify(messages.at(-1))).toContain("The render was lost");
  });
});

describe("a background job that ended while no process served its session", () => {
  it("is delivered once when two processes start together", async () => {
    server = await startScriptedModelServer({
      steps: [
        { text: "hello" },
        { text: "Got the video." },
        // Only reached if the job were delivered twice.
        { text: "Got the video again." },
      ],
    });
    const agentFile = writeAgentFile(server.model);
    const first = runChild(
      "first",
      `
        import { openAgent } from ${JSON.stringify(agentFile)};
        const agent = await openAgent(undefined);
        await (await agent.send("hi")).wait();
        await agent.dispose();
        process.stdout.write("agent " + agent.agentId + "\\n");
      `,
    );
    const agentId = /agent (\S+)\n/.exec(await first.output)?.[1] ?? "";
    const startedAt = Date.now() - 120_000;
    await createFileBackgroundJobStore(jobsDir()).put({
      jobId: "job-00000000000000aa",
      agentId,
      toolUseId: "c9",
      toolName: "render",
      state: "finished",
      owner: "a-process-that-stopped",
      startedAt,
      heartbeatAt: startedAt,
      endedAt: startedAt + 1_000,
      result: "video.mp4 rendered",
    });

    const a = runChild("recover-a", recoverySource(agentFile));
    const b = runChild("recover-b", recoverySource(agentFile));
    await Promise.all([a.output, b.output]);

    const messages = await Agent.transcript(agentId);
    expect(notificationsIn(messages, "[background job job-00000000000000aa finished]")).toBe(1);
    expect(server.requests).toHaveLength(2);
    const record = await createFileBackgroundJobStore(jobsDir()).get(
      agentId,
      "job-00000000000000aa",
    );
    expect(record?.deliveredAt).toBeTypeOf("number");
  });
});
