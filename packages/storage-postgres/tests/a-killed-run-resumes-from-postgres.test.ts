/**
 * A durable turn on PostgreSQL: the session and the lease live in the database, the process running
 * the turn is killed with SIGKILL while the model answers step three, and `recoverAgentRuns` in
 * another process continues the turn from there.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { type Agent, recoverAgentRuns } from "loopzero-sdk";
import { afterAll, describe, expect, it } from "vitest";

import { type PostgresAgentRunLeases, PostgresSessionStore } from "../src/index.js";
import { dropCreatedSchemas, freshSchemaName, NO_PG, PG_URL } from "./_postgres.js";

const here = dirname(fileURLToPath(import.meta.url));
const tsxLoader = pathToFileURL(resolve(here, "../../../node_modules/tsx/dist/loader.mjs")).href;
const sdkEntry = import.meta.resolve("loopzero-sdk");
const storesEntry = pathToFileURL(resolve(here, "../src/index.ts")).href;

const frame = (event: string, data: unknown) =>
  `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const stop = (reason: string) =>
  frame("message_delta", {
    type: "message_delta",
    delta: { stop_reason: reason },
    usage: { input_tokens: 1, output_tokens: 1 },
  }) + frame("message_stop", { type: "message_stop" });

/** Step n (1 to 3) calls `count` with n; step 4 answers in text. */
function reply(step: number): string {
  if (step <= 3) {
    return (
      frame("message_start", {}) +
      frame("content_block_start", {
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id: `tu-${String(step)}`, name: "count", input: {} },
      }) +
      frame("content_block_delta", {
        type: "content_block_delta",
        index: 0,
        delta: { type: "input_json_delta", partial_json: JSON.stringify({ n: step }) },
      }) +
      frame("content_block_stop", { type: "content_block_stop", index: 0 }) +
      stop("tool_use")
    );
  }
  return (
    frame("message_start", {}) +
    frame("content_block_start", {
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "" },
    }) +
    frame("content_block_delta", {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: "counted to three" },
    }) +
    frame("content_block_stop", { type: "content_block_stop", index: 0 }) +
    stop("end_turn")
  );
}

function toolResultCount(body: { messages: Array<{ content: unknown }> }): number {
  return body.messages
    .flatMap((m) => (Array.isArray(m.content) ? (m.content as Array<{ type: string }>) : []))
    .filter((b) => b.type === "tool_result").length;
}

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
  await dropCreatedSchemas();
});

describe.skipIf(NO_PG)("a durable turn on PostgreSQL killed mid-turn", () => {
  it("resumes at step three in another process and finishes", async () => {
    const schemaName = freshSchemaName("killed_run");
    const cwd = await mkdtemp(join(tmpdir(), "loopzero-pg-killed-run-"));
    dirs.push(cwd);
    let onHeld: () => void = () => undefined;
    let hold = true;
    const server: Server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const step = toolResultCount(JSON.parse(Buffer.concat(chunks).toString())) + 1;
      if (step === 3 && hold) {
        onHeld();
        return;
      }
      res.setHeader("content-type", "text/event-stream");
      res.end(reply(step));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    const agentFile = join(cwd, "agent.mts");
    await writeFile(
      agentFile,
      `
        import { appendFileSync } from "node:fs";
        import { Agent } from ${JSON.stringify(sdkEntry)};
        import { PostgresAgentRunLeases, PostgresSessionStore } from ${JSON.stringify(storesEntry)};
        const db = { connectionString: ${JSON.stringify(PG_URL)}, schemaName: ${JSON.stringify(schemaName)} };
        export const leases = new PostgresAgentRunLeases(db);
        export function openAgent(agentId) {
          const options = {
            apiKey: "sk-stub",
            model: { id: "claude-sonnet-4-6" },
            providers: { routes: [{ capability: "chat", provider: "anthropic" }] },
            local: { cwd: ${JSON.stringify(cwd)}, sessionStore: new PostgresSessionStore(db) },
            runLeases: leases,
            runLeaseMs: 1000,
            tools: [{
              name: "count",
              description: "Count one more",
              inputSchema: { type: "object", properties: { n: { type: "number" } } },
              handler: async (input) => {
                appendFileSync(${JSON.stringify(join(cwd, "ran.log"))}, "ran " + input.n + "\\n");
                return "counted " + input.n;
              },
            }],
          };
          return agentId === undefined ? Agent.create(options) : Agent.resume(agentId, options);
        }
      `,
    );
    const script = join(cwd, "turn.mts");
    await writeFile(
      script,
      `
        import { openAgent } from ${JSON.stringify(pathToFileURL(agentFile).href)};
        const agent = await openAgent(undefined);
        process.stdout.write("agent " + agent.agentId + "\\n");
        await (await agent.send("count to three")).wait();
      `,
    );
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ANTHROPIC_API_KEY: "sk-stub",
      ANTHROPIC_API_BASE_URL: baseUrl,
    };
    for (const key of ["OPENAI_API_KEY", "OPENROUTER_API_KEY", "LOOPZERO_API_KEY"]) delete env[key];
    const held = new Promise<void>((r) => {
      onHeld = r;
    });
    const child: ChildProcess = spawn(process.execPath, ["--import", tsxLoader, script], {
      cwd,
      env,
      stdio: ["ignore", "pipe", "inherit"],
    });
    const agentId = await new Promise<string>((resolveId, reject) => {
      let out = "";
      child.once("exit", (code) =>
        reject(new Error(`turn process exited ${String(code)}: ${out}`)),
      );
      child.stdout?.on("data", (chunk: Buffer) => {
        out += chunk.toString("utf8");
        const match = /agent (\S+)\n/.exec(out);
        if (match?.[1] !== undefined) resolveId(match[1]);
      });
    });
    await held;
    child.removeAllListeners("exit");
    const exited = new Promise<void>((r) => child.once("exit", () => r()));
    child.kill("SIGKILL");
    await exited;
    hold = false;
    process.env.ANTHROPIC_API_BASE_URL = baseUrl;
    const previousCwd = process.cwd();
    process.chdir(cwd);
    try {
      const { leases, openAgent } = (await import(pathToFileURL(agentFile).href)) as {
        leases: PostgresAgentRunLeases;
        openAgent: (id: string) => Promise<Awaited<ReturnType<typeof Agent.create>>>;
      };
      await new Promise((r) => setTimeout(r, 1100));

      const recovered = await recoverAgentRuns({
        leases,
        open: (lease) => openAgent(lease.agentId),
      });

      expect(recovered).toEqual([{ agentId, runId: expect.any(String), status: "finished" }]);
      expect(await readFile(join(cwd, "ran.log"), "utf8")).toBe("ran 1\nran 2\nran 3\n");
      const reader = new PostgresSessionStore({ connectionString: PG_URL, schemaName });
      const records = JSON.stringify(await reader.readRecords(agentId));
      await reader.dispose();
      await leases.dispose();
      expect(records).toContain("count to three");
      expect(records).toContain("counted 2");
      expect(records).toContain("counted to three");
    } finally {
      process.chdir(previousCwd);
      delete process.env.ANTHROPIC_API_BASE_URL;
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }, 60_000);
});
