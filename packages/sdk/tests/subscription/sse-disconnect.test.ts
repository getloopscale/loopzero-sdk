/**
 * `ctx.disconnect()` force-closes the transport, and `MountedSubscriptions.close()` cancels every
 * active subscription for a server shutdown. Over SSE both used to abort the handler's signal and
 * leave the response open, so frames the handler yielded afterwards still reached the client.
 */
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it, onTestFinished } from "vitest";

import { subscribe } from "../../src/subscription/loopzero-subscribe.js";
import { mountSubscriptions } from "../../src/subscription/server.js";
import type { SubscriptionDescriptor } from "../../src/subscription/types.js";

const pass = {
  safeParse: (data: unknown) => ({ success: true as const, data }),
  parse: (data: unknown) => data,
};

async function serve(
  descriptor: SubscriptionDescriptor<unknown, unknown>,
): Promise<{ baseUrl: string; close: () => void }> {
  const mounted = await mountSubscriptions({ subscriptions: { price: descriptor } });
  const server = createServer((req, res) => void mounted.handleSseRequest(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => mounted.close(),
  };
}

it("stops delivering frames once the handler calls ctx.disconnect()", async () => {
  let afterDisconnect: Promise<void> | undefined;
  const { baseUrl } = await serve({
    input: pass,
    output: pass,
    async *handler(_input, ctx) {
      yield 101;
      ctx.disconnect();
      afterDisconnect = Promise.resolve();
      yield 102;
    },
  });

  const received: unknown[] = [];
  for await (const value of subscribe("price", null, {
    baseUrl,
    transport: "sse",
    maxReconnectAttempts: 0,
  })) {
    received.push(value);
  }

  expect(afterDisconnect, "the handler ran past disconnect()").toBeDefined();
  expect(received).toEqual([101]);
});

it("ends the response on ctx.disconnect() while the handler is still waiting", async () => {
  const { baseUrl } = await serve({
    input: pass,
    output: pass,
    async *handler(_input, ctx) {
      yield 101;
      ctx.disconnect();
      // A handler that ignores its signal must not hold the client's stream open.
      await new Promise(() => {});
    },
  });

  const received: unknown[] = [];
  for await (const value of subscribe("price", null, {
    baseUrl,
    transport: "sse",
    maxReconnectAttempts: 0,
  })) {
    received.push(value);
  }

  expect(received).toEqual([101]);
});

it("cancels an active subscription and ends its stream when the mount closes", async () => {
  let signal: AbortSignal | undefined;
  const { baseUrl, close } = await serve({
    input: pass,
    output: pass,
    async *handler(_input, ctx) {
      signal = ctx.signal;
      yield 101;
      await once(ctx.signal, "abort");
    },
  });
  const stream = subscribe("price", null, { baseUrl, transport: "sse", maxReconnectAttempts: 0 });
  expect((await stream.next()).value).toBe(101);

  close();

  expect(signal?.aborted).toBe(true);
  expect(await stream.next()).toEqual({ done: true, value: undefined });
});

it("refuses a new subscription after the mount closed", async () => {
  const { baseUrl, close } = await serve({
    input: pass,
    output: pass,
    async *handler() {
      yield 101;
    },
  });
  close();

  const response = await fetch(`${baseUrl}/api/subscriptions/price`);

  expect(response.status).toBe(503);
});

it("closes an active WebSocket with 1001 and cancels its handler when the mount closes", async () => {
  let signal: AbortSignal | undefined;
  const mounted = await mountSubscriptions({
    subscriptions: {
      price: {
        input: pass,
        output: pass,
        async *handler(_input, ctx) {
          signal = ctx.signal;
          yield 101;
          await once(ctx.signal, "abort");
        },
      },
    },
  });
  const server = createServer();
  server.on("upgrade", (req, socket, head) => void mounted.handleWsUpgrade(req, socket, head));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/api/ws`);
  await once(ws, "open");
  const firstFrame = once(ws, "message");
  ws.send(JSON.stringify({ kind: "subscribe", name: "price", input: null }));
  await firstFrame;
  const closed = once(ws, "close") as Promise<[{ code: number }]>;

  mounted.close();

  const [event] = await closed;
  expect(event.code).toBe(1001);
  expect(signal?.aborted).toBe(true);
});
