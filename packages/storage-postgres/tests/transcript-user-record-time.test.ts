/**
 * PostgreSQL keeps the time the send received a user message, not the time the turn was written.
 *
 * The store saves each record's own JSON, timestamp included, so the date comes from the SDK's
 * writer. This drives a real turn through `Agent.send` against a model stub that waits before
 * replying, then reads the rows back, so the time a reader sees is the one PostgreSQL holds.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Agent, type SessionRecord } from "loopzero-sdk";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import { PostgresSessionStore } from "../src/index.js";
import { dropCreatedSchemas, freshSchemaName, NO_PG, PG_URL } from "./_postgres.js";

/** How long the stub model takes to answer. Long enough that a stamp taken after it is unmistakable. */
const MODEL_DELAY_MS = 400;
/** Work the send does before the model call (hooks, memory, prompt assembly) fits well inside this. */
const RECEIPT_EPSILON_MS = 150;

const frame = (event: string, data: unknown): string =>
  `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

interface SlowModel {
  server: Server;
  requestArrivals: number[];
}

function startSlowModel(): Promise<SlowModel & { url: string }> {
  const requestArrivals: number[] = [];
  const server = createServer((req, res) => {
    requestArrivals.push(Date.now());
    req.resume();
    req.on("end", () => {
      setTimeout(() => {
        res.statusCode = 200;
        res.setHeader("content-type", "text/event-stream");
        res.write(frame("message_start", {}));
        res.write(
          frame("content_block_start", {
            type: "content_block_start",
            index: 0,
            content_block: { type: "text", text: "" },
          }),
        );
        res.write(
          frame("content_block_delta", {
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: "the reply" },
          }),
        );
        res.write(frame("content_block_stop", { type: "content_block_stop", index: 0 }));
        res.write(
          frame("message_delta", {
            type: "message_delta",
            delta: { stop_reason: "end_turn" },
            usage: { input_tokens: 1, output_tokens: 1 },
          }),
        );
        res.write(frame("message_stop", {}));
        res.end();
      }, MODEL_DELAY_MS);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (typeof address !== "object" || address === null) throw new Error("stub did not bind");
      resolve({ server, requestArrivals, url: `http://127.0.0.1:${address.port}` });
    });
  });
}

function conversationRecord(records: readonly SessionRecord[], type: "user" | "assistant") {
  const found = records.find((r) => r.type === type && r.message !== undefined);
  if (found === undefined) throw new Error(`no ${type} record in ${JSON.stringify(records)}`);
  return found;
}

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
  await dropCreatedSchemas();
});

describe.skipIf(NO_PG)("PostgresSessionStore and the time of a user message", () => {
  let model: (SlowModel & { url: string }) | undefined;
  let previousKey: string | undefined;
  let previousUrl: string | undefined;

  beforeEach(async () => {
    previousKey = process.env.ANTHROPIC_API_KEY;
    previousUrl = process.env.ANTHROPIC_API_BASE_URL;
    model = await startSlowModel();
    process.env.ANTHROPIC_API_KEY = "sk-stub";
    process.env.ANTHROPIC_API_BASE_URL = model.url;
  });

  afterEach(async () => {
    if (previousKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = previousKey;
    if (previousUrl === undefined) delete process.env.ANTHROPIC_API_BASE_URL;
    else process.env.ANTHROPIC_API_BASE_URL = previousUrl;
    await new Promise<void>((resolve) => model?.server.close(() => resolve()));
    model = undefined;
  });

  it("stores the user record dated before the model call and the reply", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "loopzero-pg-sent-at-"));
    dirs.push(cwd);
    const store = new PostgresSessionStore({
      connectionString: PG_URL,
      schemaName: freshSchemaName("sent_at"),
    });
    const agent = await Agent.create({
      apiKey: "real-not-fixture",
      model: { id: "claude-sonnet-4-6" },
      local: { cwd, baseDir: join(cwd, "home"), sessionStore: store },
    });

    const sentAt = Date.now();
    await (await agent.send("when did I ask this?")).wait();
    await agent.dispose?.();

    const records = await store.readRecords(agent.agentId);
    await store.dispose();
    const userAt = Date.parse(conversationRecord(records, "user").timestamp);
    const assistantAt = Date.parse(conversationRecord(records, "assistant").timestamp);
    const modelCalledAt = model?.requestArrivals[0];
    if (modelCalledAt === undefined) throw new Error("the stub model was never called");
    expect(userAt).toBeGreaterThanOrEqual(sentAt);
    expect(userAt).toBeLessThanOrEqual(sentAt + RECEIPT_EPSILON_MS);
    expect(userAt).toBeLessThanOrEqual(modelCalledAt);
    expect(userAt).toBeLessThan(assistantAt);
  });
});
