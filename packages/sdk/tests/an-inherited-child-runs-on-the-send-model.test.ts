/**
 * getloopscale/loopzero-sdk#118: a delegated role declared with `model: "inherit"` runs on the model
 * of the parent's run. When `send` overrides the model, that override is the parent's model for the
 * run, so the child's request must carry it and not the one given to `Agent.create`.
 *
 * Observed on the Anthropic wire stub: the `model` of each request the provider receives.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Agent } from "../src/index.js";
import {
  blockStop,
  messageStart,
  messageStop,
  textBlockStart,
  textDelta,
  toolBlockStart,
  toolInputDelta,
} from "./helpers/anthropic-sse.js";
import { useTempCwd } from "./helpers/temp-workspace.js";

useTempCwd();

interface RecordedRequest {
  model: string;
  tools?: Array<{ name: string }>;
}

const requests: RecordedRequest[] = [];
let server: Server;

beforeEach(async () => {
  requests.length = 0;
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    requests.push(JSON.parse(Buffer.concat(chunks).toString()) as RecordedRequest);
    res.setHeader("content-type", "text/event-stream");
    if (requests.length === 1) {
      res.end(
        messageStart() +
          toolBlockStart("tu-1", "reviewer") +
          toolInputDelta(JSON.stringify({ input: "check" })) +
          blockStop() +
          messageStop("tool_use"),
      );
      return;
    }
    res.end(messageStart() + textBlockStart() + textDelta("ok") + blockStop() + messageStop());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.ANTHROPIC_API_KEY = "sk-stub";
  process.env.ANTHROPIC_API_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_BASE_URL;
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("a role with model inherit", () => {
  it("runs on the model the parent's send selected", async () => {
    const agent = await Agent.create({
      apiKey: "stub",
      model: { id: "claude-sonnet-4-6" },
      agents: { reviewer: { description: "Review", prompt: "Check", model: "inherit" } },
    });
    try {
      const run = await agent.send("go", { model: { id: "claude-opus-4-6" } });
      expect((await run.wait()).status).toBe("finished");
    } finally {
      await agent.dispose();
    }

    const parentRequests = requests.filter((r) => r.tools?.some((t) => t.name === "reviewer"));
    const childRequests = requests.filter((r) => !r.tools?.some((t) => t.name === "reviewer"));
    expect(parentRequests.map((r) => r.model)).toEqual(["claude-opus-4-6", "claude-opus-4-6"]);
    expect(childRequests.map((r) => r.model)).toEqual(["claude-opus-4-6"]);
  });
});
