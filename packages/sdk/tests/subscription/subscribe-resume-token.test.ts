/**
 * On a reconnect, `subscribe` hands the last tracked id back through the transport (the SSE
 * `Last-Event-ID` header, the WS subscribe frame's `lastEventId`), which is where the server reads
 * `ctx.lastEventId` from. The input the caller passed goes back unchanged, whatever its type.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, onTestFinished } from "vitest";
import { WebSocketServer } from "ws";

import { subscribe } from "../../src/subscription/loopzero-subscribe.js";

interface SeenRequest {
  readonly url: string;
  readonly lastEventId: string | undefined;
}

/**
 * First request: one tracked event, then the connection drops. Any later request ends the stream:
 * with the next event when it carries the resume token, with a replay of the first when it does not.
 */
async function droppingSseServer(): Promise<{ baseUrl: string; seen: SeenRequest[] }> {
  const seen: SeenRequest[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const lastEventId = req.headers["last-event-id"] as string | undefined;
    seen.push({ url: decodeURIComponent(req.url ?? ""), lastEventId });
    res.writeHead(200, { "content-type": "text/event-stream" });
    if (seen.length > 1) {
      const next = lastEventId === "1" ? "id: 2\ndata: 101\n\n" : "id: 1\ndata: 100\n\n";
      res.end(`${next}event: end\ndata:\n\n`);
      return;
    }
    res.write("id: 1\ndata: 100\n\n", () => res.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

async function collect(gen: AsyncGenerator<unknown, void, void>): Promise<unknown[]> {
  const out: unknown[] = [];
  for await (const value of gen) out.push(value);
  return out;
}

describe("SSE reconnect", () => {
  for (const input of [{ symbol: "AAPL" }, "AAPL", null, ["AAPL"]]) {
    it(`sends Last-Event-ID and the unchanged input for ${JSON.stringify(input)}`, async () => {
      const { baseUrl, seen } = await droppingSseServer();

      const values = await collect(
        subscribe("prices", input, { baseUrl, transport: "sse", retryDelayMs: () => 0 }),
      );

      expect(values).toEqual([100, 101]);
      expect(seen).toHaveLength(2);
      expect(seen[1]?.lastEventId).toBe("1");
      expect(seen[1]?.url).toBe(seen[0]?.url);
    });
  }
});

/**
 * First subscribe: one tracked event, then an error frame, which makes the client reconnect the same
 * as a dropped socket. Any later subscribe ends the stream, with the next event when it carries the
 * resume token and with a replay of the first when it does not.
 */
function wsReplies(attempt: number, lastEventId: unknown): object[] {
  if (attempt === 1) {
    return [
      { type: "tracked", id: "1", data: 100 },
      { type: "error", error: { message: "upstream hiccup" } },
    ];
  }
  const next =
    lastEventId === "1"
      ? { type: "tracked", id: "2", data: 101 }
      : { type: "tracked", id: "1", data: 100 };
  return [next, { type: "end" }];
}

describe("WS reconnect", () => {
  it("sends lastEventId on the subscribe frame and the unchanged input", async () => {
    const frames: Array<{ input?: unknown; lastEventId?: unknown }> = [];
    const server = createServer();
    const wss = new WebSocketServer({ server });
    wss.on("connection", (peer) => {
      peer.once("message", (raw) => {
        const msg = JSON.parse(String(raw)) as { input?: unknown; lastEventId?: unknown };
        frames.push(msg);
        for (const reply of wsReplies(frames.length, msg.lastEventId))
          peer.send(JSON.stringify(reply));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => {
      wss.close();
      server.closeAllConnections();
      server.close();
    });
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const values = await collect(
      subscribe("prices", "AAPL", { baseUrl, transport: "ws", retryDelayMs: () => 0 }),
    );

    expect(values).toEqual([100, 101]);
    expect(frames).toEqual([
      { kind: "subscribe", name: "prices", input: "AAPL" },
      { kind: "subscribe", name: "prices", input: "AAPL", lastEventId: "1" },
    ]);
  });
});
