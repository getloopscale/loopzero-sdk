/**
 * getloopscale/loopzero-sdk#236: a local agent created against a model `url` is reopened by another
 * process against that same `url`. The agent is created in a child process, so this process knows it
 * only from the registry on disk, as a restarted one would.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Agent } from "../src/index.js";
import { type ScriptedModelServer, startScriptedModelServer } from "../src/testing/index.js";
import { removeTempDirRobust } from "./helpers/temp-workspace.js";

const here = dirname(fileURLToPath(import.meta.url));
const sdkSrc = resolve(here, "../src/index.ts");
const tsxLoader = pathToFileURL(resolve(here, "../../../node_modules/tsx/dist/loader.mjs")).href;

let home = "";
let cwd = "";
let server: ScriptedModelServer | undefined;
const startCwd = process.cwd();

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "lz-resume-url-home-"));
  cwd = mkdtempSync(join(tmpdir(), "lz-resume-url-cwd-"));
  process.chdir(cwd);
  process.env.LOOPZERO_HOME = home;
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  process.chdir(startCwd);
  delete process.env.LOOPZERO_HOME;
  await removeTempDirRobust(home);
  await removeTempDirRobust(cwd);
});

/** Create the agent in a child process, send it one message, dispose it, and return its id. */
async function createElsewhere(model: unknown): Promise<string> {
  const script = join(cwd, "create.mts");
  writeFileSync(
    script,
    `
      import { Agent } from ${JSON.stringify(sdkSrc)};
      const agent = await Agent.create({
        apiKey: "local",
        model: ${JSON.stringify(model)},
        local: { cwd: ${JSON.stringify(cwd)} },
      });
      const result = await (await agent.send("hello")).wait();
      await agent.dispose();
      process.stdout.write("agent " + agent.agentId + " " + result.status + "\\n");
    `,
  );
  const env = { ...process.env };
  for (const key of ["OPENAI_API_KEY", "OPENROUTER_API_KEY", "LOOPZERO_API_KEY"]) delete env[key];
  const child = spawn(process.execPath, ["--import", tsxLoader, script], {
    cwd,
    env,
    stdio: ["ignore", "pipe", "inherit"],
  });
  let out = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    out += chunk.toString("utf8");
  });
  const code = await new Promise<number | null>((r) => child.on("exit", r));
  const match = /agent (\S+) finished\n/.exec(out);
  if (code !== 0 || match?.[1] === undefined) {
    throw new Error(`the creating process exited ${String(code)}: ${out}`);
  }
  return match[1];
}

describe("an agent reopened by another process", () => {
  it("sends its next turn to the model url it was created with", async () => {
    server = await startScriptedModelServer({ steps: [{ text: "hi" }, { text: "back again" }] });
    const agentId = await createElsewhere(server.model);

    const agent = await Agent.resume(agentId, { apiKey: "local", local: { cwd } });
    const result = await (await agent.send("are you there?")).wait();
    await agent.dispose();

    expect(result.status).toBe("finished");
    expect(result.result).toBe("back again");
    expect(server.requests).toHaveLength(2);
  });

  it("keeps the model params it was created with", async () => {
    server = await startScriptedModelServer({ steps: [{ text: "hi" }, { text: "back again" }] });
    const params = [{ id: "temperature", value: "0.2" }];
    const agentId = await createElsewhere({ ...server.model, params });

    const agent = await Agent.resume(agentId, { apiKey: "local", local: { cwd } });
    await agent.dispose();

    expect(agent.model).toMatchObject({ id: server.model.id, params });
  });
});
