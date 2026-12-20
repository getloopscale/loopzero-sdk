/**
 * The WebSocket client against a real `ws` server: a dropped socket is a disconnect that
 * `subscribe` reconnects from, a refused upgrade under `auto` falls back to SSE, and an abort while
 * connecting sends nothing on the socket.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { expect, it, onTestFinished } from "vitest";
import { WebSocketServer, type WebSocket as WsPeer } from "ws";

import { subscribe } from "../../src/subscription/loopzero-subscribe.js";

interface TestServer {
  readonly baseUrl: string;
  readonly server: Server;
  readonly wss: WebSocketServer;
}

async function startServer(
  onRequest: (req: IncomingMessage, res: ServerResponse) => void = (_req, res) => {
    res.writeHead(404);
    res.end();
  },
): Promise<TestServer> {
  const server = createServer(onRequest);
  const wss = new WebSocketServer({ noServer: true });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => {
    wss.close();
    server.closeAllConnections();
    server.close();
  });
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server, wss };
}

function accept(t: TestServer, onPeer: (peer: WsPeer) => void): void {
  t.server.on("upgrade", (req, socket, head) => {
    t.wss.handleUpgrade(req, socket as Socket, head, onPeer);
  });
}

async function collect(gen: AsyncGenerator<unknown, void, void>): Promise<unknown[]> {
  const out: unknown[] = [];
  for await (const value of gen) out.push(value);
  return out;
}

it("reconnects after the socket drops without an end frame", async () => {
  const t = await startServer();
  let connections = 0;
  accept(t, (peer) => {
    connections += 1;
    const first = connections === 1;
    peer.once("message", () => {
      if (first) {
        peer.send(JSON.stringify({ type: "tracked", id: "1", data: 100 }), () => peer.terminate());
        return;
      }
      peer.send(JSON.stringify({ type: "tracked", id: "2", data: 101 }));
      peer.send(JSON.stringify({ type: "end" }));
    });
  });

  const values = await collect(
    subscribe("feed", {}, { baseUrl: t.baseUrl, transport: "ws", retryDelayMs: () => 0 }),
  );

  expect(values).toEqual([100, 101]);
  expect(connections).toBe(2);
});

for (const code of [1000, undefined]) {
  it(`ends cleanly when the server closes with ${code ?? "no code"} after its last frame`, async () => {
    const t = await startServer();
    accept(t, (peer) => {
      peer.once("message", () => {
        peer.send(JSON.stringify({ type: "data", data: 100 }), () => peer.close(code));
      });
    });

    const values = await collect(
      subscribe("feed", {}, { baseUrl: t.baseUrl, transport: "ws", maxReconnectAttempts: 0 }),
    );

    expect(values).toEqual([100]);
  });
}

it("ends without reconnecting when the server closes with an application code (4001)", async () => {
  const t = await startServer();
  let connections = 0;
  accept(t, (peer) => {
    connections += 1;
    const first = connections === 1;
    peer.once("message", () => {
      // A reconnect would be answered with an end frame, so a wrong reconnect shows in the count.
      if (!first) return peer.send(JSON.stringify({ type: "end" }));
      peer.send(JSON.stringify({ type: "data", data: 100 }), () => peer.close(4001, "revoked"));
    });
  });

  const values = await collect(
    subscribe("feed", {}, { baseUrl: t.baseUrl, transport: "ws", retryDelayMs: () => 0 }),
  );

  expect(values).toEqual([100]);
  expect(connections).toBe(1);
});

it("treats a server going away (1001) as a disconnect to reconnect from", async () => {
  const t = await startServer();
  let connections = 0;
  accept(t, (peer) => {
    connections += 1;
    const first = connections === 1;
    peer.once("message", () => {
      if (first) {
        peer.close(1001, "restarting");
        return;
      }
      peer.send(JSON.stringify({ type: "data", data: 101 }));
      peer.send(JSON.stringify({ type: "end" }));
    });
  });

  const values = await collect(
    subscribe("feed", {}, { baseUrl: t.baseUrl, transport: "ws", retryDelayMs: () => 0 }),
  );

  expect(values).toEqual([101]);
  expect(connections).toBe(2);
});

it("falls back to SSE when the automatic WebSocket upgrade is refused", async () => {
  let upgrades = 0;
  const t = await startServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end("data: 101\n\nevent: end\ndata:\n\n");
  });
  t.server.on("upgrade", (_req, socket: Socket) => {
    upgrades += 1;
    socket.end("HTTP/1.1 404 Not Found\r\n\r\n");
  });

  const values = await collect(
    subscribe(
      "feed",
      {},
      {
        baseUrl: t.baseUrl,
        transport: "auto",
        maxReconnectAttempts: 1,
        retryDelayMs: () => 0,
      },
    ),
  );

  expect(values).toEqual([101]);
  expect(upgrades).toBe(1);
});

it("sends no subscribe frame when the caller aborts while the socket connects", async () => {
  const t = await startServer();
  const controller = new AbortController();
  const received: string[] = [];
  const peerClosed = new Promise<void>((resolve) => {
    t.server.on("upgrade", (req, socket, head) => {
      controller.abort();
      t.wss.handleUpgrade(req, socket as Socket, head, (peer) => {
        peer.on("message", (raw) => {
          received.push(String(raw));
          peer.send(JSON.stringify({ type: "end" }));
        });
        peer.once("close", () => resolve());
      });
    });
  });

  const values = await collect(
    subscribe(
      "feed",
      {},
      {
        baseUrl: t.baseUrl,
        transport: "ws",
        signal: controller.signal,
        retryDelayMs: () => 0,
      },
    ),
  );
  await peerClosed;

  expect(values).toEqual([]);
  expect(received).toEqual([]);
});
