import { createServer, type Server } from "node:http";

import { describe, expect, it } from "vitest";

import { Agent } from "../src/index.js";
import { messageDelta, sseFrame } from "./helpers/anthropic-sse.js";
import { useTempCwd } from "./helpers/temp-workspace.js";

/**
 * getloopscale/loopzero#82: the turn after a tool call must still see that call.
 *
 * The in-memory history that seeds the next `send` kept only the assistant's final text, so the
 * second turn showed the model "The output was: 2026" with no `tool_use` or `tool_result` behind it.
 * Asked whether it had run the command, the model said no, called its own output invented and
 * asked to run it again. The transcript on disk had both blocks; only the live cache dropped them.
 *
 * The assertions read what reaches the provider on the second turn, the only place the loss shows.
 */
useTempCwd();

interface Stub {
  server: Server;
  url: string;
  bodies: Array<{ messages?: Array<{ role: string; content: unknown }> }>;
}

/** The SSE frames of the stub's reply to its `count`-th request. */
function replyFrames(count: number): string[] {
  if (count > 1) {
    const text = count === 2 ? "2026" : "yes";
    return [
      sseFrame(
        "content_block_delta",
        JSON.stringify({
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text },
        }),
      ),
      messageDelta("end_turn", { input_tokens: 20, output_tokens: 5 }),
    ];
  }
  return [
    sseFrame(
      "content_block_start",
      JSON.stringify({
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id: "tu-1", name: "read_clock", input: {} },
      }),
    ),
    sseFrame(
      "content_block_delta",
      JSON.stringify({
        type: "content_block_delta",
        index: 0,
        delta: { type: "input_json_delta", partial_json: "{}" },
      }),
    ),
    sseFrame("content_block_stop", JSON.stringify({ type: "content_block_stop", index: 0 })),
    messageDelta("tool_use", { input_tokens: 10, output_tokens: 5 }),
  ];
}

/** Turn 1: a `read_clock` call, then the text "2026". Every later request: the text "yes". */
function startStub(): Promise<Stub> {
  const bodies: Stub["bodies"] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
    });
    req.on("end", () => {
      if (req.url !== "/v1/messages") {
        res.statusCode = 404;
        res.end();
        return;
      }
      bodies.push(JSON.parse(raw));
      res.statusCode = 200;
      res.setHeader("content-type", "text/event-stream");
      res.write(sseFrame("message_start", "{}"));
      for (const frame of replyFrames(bodies.length)) res.write(frame);
      res.write(sseFrame("message_stop", "{}"));
      res.end();
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const a = server.address();
      if (typeof a !== "object" || a === null) throw new Error("bind failed");
      resolve({ server, url: `http://127.0.0.1:${a.port}`, bodies });
    });
  });
}

/** Two sends on one agent; returns every request body the provider received. */
async function twoTurns(): Promise<Stub["bodies"]> {
  const stub = await startStub();
  const prevKey = process.env.ANTHROPIC_API_KEY;
  const prevUrl = process.env.ANTHROPIC_API_BASE_URL;
  // `apiKey: "real-not-fixture"` forces the real local runtime; the env key is what the stub sees.
  process.env.ANTHROPIC_API_KEY = "sk-stub";
  process.env.ANTHROPIC_API_BASE_URL = stub.url;
  try {
    const agent = await Agent.create({
      apiKey: "real-not-fixture",
      model: { id: "claude-sonnet-4-6" },
      tools: [
        {
          name: "read_clock",
          description: "Reads the current year.",
          inputSchema: { type: "object", properties: {} },
          handler: () => "2026",
        },
      ],
    });
    for (const message of ["What year is it? Use the tool.", "Did you run the tool?"]) {
      const run = await agent.send(message);
      await run.wait();
    }
    agent.dispose();
    return stub.bodies;
  } finally {
    if (prevKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = prevKey;
    if (prevUrl === undefined) delete process.env.ANTHROPIC_API_BASE_URL;
    else process.env.ANTHROPIC_API_BASE_URL = prevUrl;
    stub.server.close();
  }
}

type Block = Record<string, unknown>;

function blocksOf(body: Stub["bodies"][number] | undefined, role: string): Block[] {
  return (body?.messages ?? [])
    .filter((m) => m.role === role)
    .flatMap((m) => (Array.isArray(m.content) ? (m.content as Block[]) : []));
}

describe("the turn after a tool call", () => {
  it("still shows the model the call and its result", async () => {
    const bodies = await twoTurns();
    expect(bodies, "turn 1 takes two requests and turn 2 one").toHaveLength(3);
    const secondTurn = bodies[2];

    expect(blocksOf(secondTurn, "assistant")).toContainEqual(
      expect.objectContaining({ type: "tool_use", id: "tu-1", name: "read_clock" }),
    );
    expect(blocksOf(secondTurn, "user")).toContainEqual(
      expect.objectContaining({ type: "tool_result", tool_use_id: "tu-1" }),
    );
  });

  it("keeps the order: question, call, result, answer, next question", async () => {
    const bodies = await twoTurns();
    const shape = (bodies[2]?.messages ?? []).map((m) => {
      const kinds = Array.isArray(m.content)
        ? (m.content as Block[]).map((b) => String(b.type))
        : ["text"];
      return `${m.role}:${kinds.join("+")}`;
    });

    expect(shape).toEqual([
      "user:text",
      "assistant:tool_use",
      "user:tool_result",
      "assistant:text",
      "user:text",
    ]);
  });
});
