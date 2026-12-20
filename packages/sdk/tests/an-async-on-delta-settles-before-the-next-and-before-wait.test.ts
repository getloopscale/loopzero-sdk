/**
 * getloopscale/loopzero-sdk#120: `SendOptions.onDelta` may return a promise, and the loop awaits it.
 * Each callback must settle before the next one starts and before `run.wait()` resolves, so a
 * consumer can rely on run completion to mean its streamed updates were processed.
 *
 * Observed on the Anthropic wire stub, with two text deltas in one response.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Agent } from "../src/index.js";
import {
  blockStop,
  messageStart,
  messageStop,
  textBlockStart,
  textDelta,
} from "./helpers/anthropic-sse.js";
import { useTempCwd } from "./helpers/temp-workspace.js";

useTempCwd();

let server: Server;
let responseFinished: Promise<void>;

beforeEach(async () => {
  let markFinished: () => void = () => undefined;
  responseFinished = new Promise<void>((resolve) => {
    markFinished = resolve;
  });
  server = createServer((req, res) => {
    req.resume();
    res.on("finish", markFinished);
    res.setHeader("content-type", "text/event-stream");
    res.end(
      messageStart() +
        textBlockStart() +
        textDelta("A") +
        textDelta("B") +
        blockStop() +
        messageStop(),
    );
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

/** Let the event loop run a few full turns, so a run that did not wait gets to move on. */
async function yieldEventLoopTurns(turns: number): Promise<void> {
  for (let i = 0; i < turns; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
}

it("settles each async onDelta before the next one and before run.wait() resolves", async () => {
  const order: string[] = [];
  const agent = await Agent.create({ apiKey: "stub", model: { id: "claude-sonnet-4-6" } });
  try {
    const run = await agent.send("hi", {
      async onDelta({ update }) {
        if (update.type !== "text-delta") return;
        order.push(`start ${update.text}`);
        // The callback stays pending until the whole response has left the stub and the event
        // loop has turned a few times: long enough for a loop that does not await it to parse the
        // next delta and finish the run.
        await responseFinished;
        await yieldEventLoopTurns(10);
        order.push(`end ${update.text}`);
      },
    });
    const result = await run.wait();
    order.push(`wait ${result.status}`);
  } finally {
    await agent.dispose();
  }

  expect(order).toEqual(["start A", "end A", "start B", "end B", "wait finished"]);
});
