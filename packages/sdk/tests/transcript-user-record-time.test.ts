/**
 * The transcript stamps a user message with the time the send received it.
 *
 * The user record used to be built after the turn, together with the assistant record, and
 * `SessionTranscript` stamped every record with the clock at the moment it was appended. A turn
 * whose model call took a second therefore stored the user message a second after it arrived, and
 * after the reply it caused: an export ordered by time showed the answer before the question.
 *
 * The model here is a local Anthropic wire stub that waits before replying, so the turn takes a
 * time the clock can see. Each store the SDK ships is driven through `Agent.send`, because the
 * defect lived in the wiring between the send and the writer, not in any one store.
 */
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Agent } from "../src/agent.js";
import { FsSessionStore } from "../src/internal/persistence/fs-session-store.js";
import { InMemorySessionStore } from "../src/internal/persistence/in-memory-session-store.js";
import { SqliteSessionStore } from "../src/internal/persistence/sqlite-session-store.js";
import {
  clearAgentRegistry,
  invalidateRegistryHydration,
} from "../src/internal/runtime/registry/agent-registry.js";
import { clearAllSessions, flushSessionWrites } from "../src/internal/session/agent-session.js";
import { persistTurn } from "../src/internal/session/agent-session-store.js";
import type { SessionRecord, SessionStore } from "../src/types/session-store.js";
import type { UsageRecordStore } from "../src/types/usage-record-store.js";
import {
  blockStop,
  messageDelta,
  sseFrame,
  textBlockStart,
  textDelta,
} from "./helpers/anthropic-sse.js";
import { useTempCwd } from "./helpers/temp-workspace.js";

/** How long the stub model takes to answer. Long enough that a stamp taken after it is unmistakable. */
const MODEL_DELAY_MS = 400;
/** Work the send does before the model call (hooks, memory, prompt assembly) fits well inside this. */
const RECEIPT_EPSILON_MS = 150;

interface SlowModel {
  server: Server;
  url: string;
  /** When each request reached the stub, in epoch milliseconds. */
  requestArrivals: number[];
}

function startSlowModel(): Promise<SlowModel> {
  const requestArrivals: number[] = [];
  const server = createServer((req, res) => {
    requestArrivals.push(Date.now());
    req.resume();
    req.on("end", () => {
      setTimeout(() => {
        res.statusCode = 200;
        res.setHeader("content-type", "text/event-stream");
        res.write(sseFrame("message_start", "{}"));
        res.write(textBlockStart());
        res.write(textDelta("the reply"));
        res.write(blockStop());
        res.write(messageDelta("end_turn", { input_tokens: 1, output_tokens: 1 }));
        res.write(sseFrame("message_stop", "{}"));
        res.end();
      }, MODEL_DELAY_MS);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (typeof address !== "object" || address === null) throw new Error("stub did not bind");
      resolve({ server, url: `http://127.0.0.1:${address.port}`, requestArrivals });
    });
  });
}

const storeFactories: Array<[string, (cwd: string) => SessionStore]> = [
  ["FsSessionStore", (cwd) => new FsSessionStore({ baseDir: join(cwd, "home"), cwd })],
  ["InMemorySessionStore", () => new InMemorySessionStore()],
  ["SqliteSessionStore", (cwd) => new SqliteSessionStore({ filePath: join(cwd, "sessions.db") })],
];

function conversationRecord(records: readonly SessionRecord[], type: "user" | "assistant") {
  const found = records.find((r) => r.type === type && r.message !== undefined);
  if (found === undefined) throw new Error(`no ${type} record in ${JSON.stringify(records)}`);
  return found;
}

describe("a transcript's user record carries the time the send received it", () => {
  useTempCwd();
  let model: SlowModel | undefined;
  let previousKey: string | undefined;
  let previousUrl: string | undefined;

  beforeEach(async () => {
    clearAgentRegistry();
    clearAllSessions();
    invalidateRegistryHydration();
    previousKey = process.env.ANTHROPIC_API_KEY;
    previousUrl = process.env.ANTHROPIC_API_BASE_URL;
    model = await startSlowModel();
    process.env.ANTHROPIC_API_KEY = "sk-stub";
    process.env.ANTHROPIC_API_BASE_URL = model.url;
  });

  afterEach(async () => {
    await flushSessionWrites();
    clearAgentRegistry();
    clearAllSessions();
    if (previousKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = previousKey;
    if (previousUrl === undefined) delete process.env.ANTHROPIC_API_BASE_URL;
    else process.env.ANTHROPIC_API_BASE_URL = previousUrl;
    await new Promise<void>((resolve) => model?.server.close(() => resolve()));
    model = undefined;
  });

  it.each(
    storeFactories,
  )("%s stores the user record before the model call and the reply", async (_name, makeStore) => {
    const cwd = process.cwd();
    const store = makeStore(cwd);
    const agent = await Agent.create({
      apiKey: "real-not-fixture",
      model: { id: "claude-sonnet-4-6" },
      local: { cwd, sessionStore: store },
    });

    const sentAt = Date.now();
    await (await agent.send("when did I ask this?")).wait();
    await agent.dispose();
    await flushSessionWrites();

    const records = await store.readRecords(agent.agentId);
    const userAt = Date.parse(conversationRecord(records, "user").timestamp);
    const assistantAt = Date.parse(conversationRecord(records, "assistant").timestamp);
    const modelCalledAt = model?.requestArrivals[0];
    if (modelCalledAt === undefined) throw new Error("the stub model was never called");

    // The reply took MODEL_DELAY_MS; the turn really was measurable.
    expect(assistantAt - modelCalledAt).toBeGreaterThanOrEqual(MODEL_DELAY_MS - 5);
    expect(userAt).toBeGreaterThanOrEqual(sentAt);
    expect(userAt).toBeLessThanOrEqual(sentAt + RECEIPT_EPSILON_MS);
    expect(userAt).toBeLessThanOrEqual(modelCalledAt);
    expect(userAt).toBeLessThan(assistantAt);
  });

  it("dates a reply by when the run ended, so the next message never comes out before it", async () => {
    const cwd = process.cwd();
    const store = new InMemorySessionStore();
    // The turn is written after the caller's wait() resolves, behind the usage write. A slow usage
    // store holds the write long enough for the caller to send again first, as a busy host does.
    const slowUsage: UsageRecordStore = {
      appendUsage: () => new Promise((resolve) => setTimeout(resolve, 100)),
    };
    const agent = await Agent.create({
      apiKey: "real-not-fixture",
      model: { id: "claude-sonnet-4-6" },
      local: { cwd, sessionStore: store, usageStore: slowUsage },
    });

    await (await agent.send("first")).wait();
    await (await agent.send("second")).wait();
    await agent.dispose();
    await flushSessionWrites();

    const conversation = (await store.readRecords(agent.agentId)).filter(
      (r) => (r.type === "user" || r.type === "assistant") && r.message !== undefined,
    );
    expect(conversation.map((r) => r.type)).toEqual(["user", "assistant", "user", "assistant"]);
    const times = conversation.map((r) => Date.parse(r.timestamp));
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });
});

describe("persistTurn dates the user record", () => {
  const loc = { cwd: "/tmp/loopzero-proj", agentId: "agent-sent-at", model: "test-model" };
  const reply = [
    {
      type: "agentConversationTurn" as const,
      turn: { steps: [{ type: "assistantMessage" as const, message: { text: "answer" } }] },
    },
  ];

  it("uses userSentAt for the user record and the write time for the reply", async () => {
    const store = new InMemorySessionStore();
    const sentAt = new Date(Date.now() - 60_000);

    await persistTurn(store, loc, loc.agentId, {
      userText: "question",
      userSentAt: sentAt,
      conversation: reply,
    });

    const records = await store.readRecords(loc.agentId);
    expect(conversationRecord(records, "user").timestamp).toBe(sentAt.toISOString());
    expect(Date.parse(conversationRecord(records, "assistant").timestamp)).toBeGreaterThan(
      sentAt.getTime(),
    );
  });

  it("stamps the write time when no userSentAt is given", async () => {
    const store = new InMemorySessionStore();
    const before = Date.now();

    await persistTurn(store, loc, loc.agentId, { userText: "question", conversation: reply });

    const userAt = Date.parse(
      conversationRecord(await store.readRecords(loc.agentId), "user").timestamp,
    );
    expect(userAt).toBeGreaterThanOrEqual(before);
  });
});
