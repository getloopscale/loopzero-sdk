/**
 * `loopzero-sdk/mcp-events` against the Events extension's webhook delivery (SEP-3415).
 *
 * The signing is checked against what a real server sent: `fixtures/events-webhook-recorded.json`
 * holds the verification challenge and one event that `mcp-webhook-events` 0.2.0 (on the official
 * Python MCP SDK, signing with `standardwebhooks` 1.4.2) POSTed to a callback on 2026-12-06, with
 * the secret it was given. With the signer proven on that record, the local server below signs its
 * own messages the same way and plays the server side over real HTTP: it answers `events/list`,
 * runs the challenge inside `events/subscribe`, and posts events.
 */
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createMcpEventSecret,
  createMcpEventSubscriber,
  MCP_EVENT_SIGNATURE_HEADER,
  type McpEventDelivery,
  signMcpEvent,
  signMcpEventWebhook,
  verifyMcpEventSignature,
  verifyMcpEventWebhook,
} from "../../src/mcp-events.js";

interface RecordedPost {
  headers: Record<string, string>;
  body: string;
}

const recorded = JSON.parse(
  readFileSync(new URL("./fixtures/events-webhook-recorded.json", import.meta.url), "utf8"),
) as { secret: string; posts: [RecordedPost, RecordedPost] };

function headersOf(post: RecordedPost) {
  return {
    id: post.headers["webhook-id"],
    timestamp: post.headers["webhook-timestamp"],
    signature: post.headers["webhook-signature"],
  };
}

describe("Standard Webhooks signing, against a recorded server", () => {
  it("signs the recorded verification and event exactly as the server did", () => {
    for (const post of recorded.posts) {
      const { id, timestamp, signature } = headersOf(post);
      expect(
        signMcpEventWebhook(recorded.secret, id as string, timestamp as string, post.body),
      ).toBe(signature);
    }
  });

  it("accepts the recorded event at its own time, and refuses it tampered, late or unsigned", () => {
    const post = recorded.posts[1];
    const at = Number(post.headers["webhook-timestamp"]);
    const headers = headersOf(post);
    expect(verifyMcpEventWebhook(recorded.secret, post.body, headers, { nowSeconds: at })).toBe(
      true,
    );
    expect(
      verifyMcpEventWebhook(recorded.secret, post.body, headers, { nowSeconds: at + 300 }),
    ).toBe(true);
    expect(
      verifyMcpEventWebhook(recorded.secret, post.body, headers, { nowSeconds: at + 301 }),
    ).toBe(false);
    expect(
      verifyMcpEventWebhook(recorded.secret, post.body, headers, { nowSeconds: at - 301 }),
    ).toBe(false);
    expect(
      verifyMcpEventWebhook(recorded.secret, `${post.body} `, headers, { nowSeconds: at }),
    ).toBe(false);
    expect(
      verifyMcpEventWebhook(createMcpEventSecret(), post.body, headers, { nowSeconds: at }),
    ).toBe(false);
    expect(
      verifyMcpEventWebhook(
        recorded.secret,
        post.body,
        { ...headers, id: "evt_other" },
        { nowSeconds: at },
      ),
    ).toBe(false);
    for (const missing of ["id", "timestamp", "signature"] as const) {
      expect(
        verifyMcpEventWebhook(
          recorded.secret,
          post.body,
          { ...headers, [missing]: undefined },
          { nowSeconds: at },
        ),
      ).toBe(false);
    }
    expect(
      verifyMcpEventWebhook(
        recorded.secret,
        post.body,
        { ...headers, timestamp: "12a" },
        { nowSeconds: at },
      ),
    ).toBe(false);
  });

  it("accepts any one of several signatures, as during a secret rotation", () => {
    const post = recorded.posts[1];
    const at = Number(post.headers["webhook-timestamp"]);
    const headers = headersOf(post);
    const rotated = { ...headers, signature: `v1,AAAA ${headers.signature}` };
    expect(verifyMcpEventWebhook(recorded.secret, post.body, rotated, { nowSeconds: at })).toBe(
      true,
    );
  });

  it("makes a whsec_ secret of 32 random bytes", () => {
    const secret = createMcpEventSecret();
    expect(secret).toMatch(/^whsec_[A-Za-z0-9+/]+=*$/);
    expect(Buffer.from(secret.slice(6), "base64")).toHaveLength(32);
    expect(createMcpEventSecret()).not.toBe(secret);
  });
});

interface Subscription {
  id: string;
  name: string;
  arguments: unknown;
  url: string;
  secret: string;
}

interface ServerBehavior {
  /** Requests the server received, in order. */
  calls?: { method: string; params: Record<string, unknown> }[];
  /** Answer this method with a JSON-RPC error. */
  errorOn?: string;
  /** Echo a wrong challenge check: the server fails the subscribe when the echo does not match. */
  events?: unknown[];
  /** Result returned for events/subscribe instead of a grant. */
  subscribeResult?: unknown;
  /** `refreshBefore` granted. Default one week from now. */
  refreshBefore?: () => string | null;
}

const now = () => Math.floor(Date.now() / 1000);

async function post(
  url: string,
  secret: string,
  body: string,
  options: { id?: string; subscriptionId?: string; timestamp?: number; signature?: string } = {},
): Promise<{ status: number; body: string }> {
  const id = options.id ?? `msg_${Math.random().toString(16).slice(2)}`;
  const timestamp = options.timestamp ?? now();
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "webhook-id": id,
      "webhook-timestamp": String(timestamp),
      "webhook-signature": options.signature ?? signMcpEventWebhook(secret, id, timestamp, body),
      ...(options.subscriptionId === undefined
        ? {}
        : { "x-mcp-subscription-id": options.subscriptionId }),
    },
    body,
  });
  return { status: response.status, body: await response.text() };
}

/** Sends an event the way the extension does: body, `webhook-id` = event id, subscription header. */
function sendEvent(sub: Subscription, data: unknown, eventId = `evt_${sub.name}_1`) {
  const body = JSON.stringify({
    eventId,
    name: sub.name,
    timestamp: new Date().toISOString(),
    data,
    cursor: null,
  });
  return post(sub.url, sub.secret, body, { id: eventId, subscriptionId: sub.id });
}

/** The answer to anything but `events/subscribe`, or `undefined` for that one. */
function otherMethod(
  method: string,
  behavior: ServerBehavior,
): Record<string, unknown> | undefined {
  if (method === behavior.errorOn) return { error: { code: -32602, message: "nope" } };
  if (method === "events/list") return { result: { events: behavior.events ?? [] } };
  if (method !== "events/subscribe") return { result: {} };
  return undefined;
}

/** The extension's verification: a signed single-use challenge the receiver must echo. */
async function challengeEchoed(delivery: { url: string; secret: string }, id: string) {
  const challenge = `challenge-${Math.random().toString(16).slice(2)}`;
  const verification = await post(
    delivery.url,
    delivery.secret,
    JSON.stringify({ type: "verification", challenge }),
    { id: `msg_verification_${id}`, subscriptionId: id },
  ).catch(() => ({ status: 0, body: "" }));
  try {
    const echoed = (JSON.parse(verification.body) as { challenge?: unknown }).challenge;
    return verification.status === 200 && echoed === challenge;
  } catch {
    return false;
  }
}

async function startServer(
  subs: Subscription[],
  behavior: ServerBehavior = {},
): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
    });
    req.on("end", async () => {
      const msg = JSON.parse(raw) as {
        id: number;
        method: string;
        params: Record<string, unknown>;
      };
      const reply = (payload: Record<string, unknown>) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, ...payload }));
      };
      behavior.calls?.push({ method: msg.method, params: msg.params });
      const other = otherMethod(msg.method, behavior);
      if (other !== undefined) {
        reply(other);
        return;
      }
      const { name, delivery } = msg.params as {
        name: string;
        delivery: { mode: string; url: string; secret: string };
      };
      const id = `sub_${name}`;
      if (!(await challengeEchoed(delivery, id))) {
        reply({
          error: {
            code: -32015,
            message: "Callback endpoint error",
            data: { reason: "challenge_failed" },
          },
        });
        return;
      }
      subs.push({
        id,
        name,
        arguments: msg.params.arguments,
        url: delivery.url,
        secret: delivery.secret,
      });
      const refreshBefore =
        behavior.refreshBefore?.() ?? new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
      reply({
        result: behavior.subscribeResult ?? { id, refreshBefore, cursor: null, truncated: false },
      });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp` };
}

describe("the deprecated sha256= helpers of the first version", () => {
  it("still sign and verify the way 0.2 did, for code written against it", () => {
    const signature = signMcpEvent("secret", "{}");
    expect(MCP_EVENT_SIGNATURE_HEADER).toBe("x-mcp-signature");
    // HMAC-SHA256 of "{}" keyed by "secret", hex.
    expect(signature).toBe(
      "sha256=77325902caca812dc259733aacd046b73817372c777b8d95b402647474516e13",
    );
    expect(verifyMcpEventSignature("secret", "{}", signature)).toBe(true);
    expect(verifyMcpEventSignature("secret", "{} ", signature)).toBe(false);
    expect(verifyMcpEventSignature("secret", "{}", undefined)).toBe(false);
  });
});

describe("mcp events subscription over webhook delivery", () => {
  const cleanup: Array<() => Promise<void>> = [];
  afterEach(async () => {
    vi.useRealTimers();
    for (const fn of cleanup.splice(0)) await fn();
  });

  async function setup(
    behavior: ServerBehavior = {},
    options: { port?: number; callbackOrigin?: string } = {},
  ) {
    const subs: Subscription[] = [];
    const { server, url } = await startServer(subs, behavior);
    const subscriber = createMcpEventSubscriber({ server: { type: "http", url }, ...options });
    cleanup.push(
      () => subscriber.close(),
      () => new Promise<void>((r) => server.close(() => r())),
    );
    return { subs, subscriber };
  }

  it("subscribes each name with a webhook delivery and a whsec_ secret, passing the challenge", async () => {
    const calls: NonNullable<ServerBehavior["calls"]> = [];
    const { subs, subscriber } = await setup({ calls });
    const sub = await subscriber.subscribe({
      events: ["ticket.updated", "ticket.closed"],
      arguments: { ticket_id: "T-1" },
      onEvent: () => {},
    });
    expect((sub.subscriptions ?? []).map((s) => [s.name, s.id])).toEqual([
      ["ticket.updated", "sub_ticket.updated"],
      ["ticket.closed", "sub_ticket.closed"],
    ]);
    // The field kept from the one-subscription shape names the first grant.
    expect(sub.subscriptionId).toBe("sub_ticket.updated");
    const subscribes = calls.filter((c) => c.method === "events/subscribe");
    expect(subscribes).toHaveLength(2);
    for (const { params } of subscribes) {
      const delivery = params.delivery as { mode: string; url: string; secret: string };
      expect(params.arguments).toEqual({ ticket_id: "T-1" });
      expect(delivery.mode).toBe("webhook");
      expect(delivery.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp-events\/[0-9a-f]{32}$/);
      expect(Buffer.from(delivery.secret.slice(6), "base64")).toHaveLength(32);
    }
    expect(subs.map((s) => s.name)).toEqual(["ticket.updated", "ticket.closed"]);
  });

  it("delivers a signed event once, with its subscription id, name and event id", async () => {
    const { subs, subscriber } = await setup();
    const got: McpEventDelivery[] = [];
    await subscriber.subscribe({ events: ["ticket.updated"], onEvent: (d) => void got.push(d) });
    const s = subs[0] as Subscription;

    const first = await sendEvent(s, { ticket_id: "T-1", summary: "Customer replied" });
    expect(first.status).toBe(200);
    // A retry keeps the event's webhook-id; it is answered 200 and not handed on again.
    expect((await sendEvent(s, { ticket_id: "T-1", summary: "Customer replied" })).status).toBe(
      200,
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({
      subscriptionId: "sub_ticket.updated",
      event: {
        name: "ticket.updated",
        eventId: "evt_ticket.updated_1",
        data: { ticket_id: "T-1", summary: "Customer replied" },
        cursor: null,
      },
    });
  });

  it("answers 401 to a wrong or stale signature and never hands it on", async () => {
    const { subs, subscriber } = await setup();
    const got: McpEventDelivery[] = [];
    await subscriber.subscribe({ events: ["x"], onEvent: (d) => void got.push(d) });
    const s = subs[0] as Subscription;
    const body = JSON.stringify({ eventId: "evt_1", name: "x", data: {} });
    const wrong = await post(s.url, createMcpEventSecret(), body, { subscriptionId: s.id });
    const stale = await post(s.url, s.secret, body, {
      subscriptionId: s.id,
      timestamp: now() - 600,
    });
    const unsigned = await post(s.url, s.secret, body, { subscriptionId: s.id, signature: "" });
    expect([wrong.status, stale.status, unsigned.status]).toEqual([401, 401, 401]);
    await new Promise((r) => setTimeout(r, 20));
    expect(got).toHaveLength(0);
  });

  it("answers 400 to a signed body that is not an event, and 404 to another subscription's id", async () => {
    const { subs, subscriber } = await setup();
    const got: McpEventDelivery[] = [];
    await subscriber.subscribe({ events: ["x"], onEvent: (d) => void got.push(d) });
    const s = subs[0] as Subscription;
    for (const body of [
      "not json",
      "null",
      "[]",
      JSON.stringify({ name: "x" }),
      JSON.stringify({ eventId: "evt_1" }),
      JSON.stringify({ type: "verification" }),
    ]) {
      expect((await post(s.url, s.secret, body, { subscriptionId: s.id })).status).toBe(400);
    }
    const body = JSON.stringify({ eventId: "evt_1", name: "x", data: {} });
    expect((await post(s.url, s.secret, body)).status).toBe(400);
    expect((await post(s.url, s.secret, body, { subscriptionId: "sub_other" })).status).toBe(404);
    expect(got).toHaveLength(0);
  });

  it("subscribes every webhook event the server lists when no names are given", async () => {
    const { subs, subscriber } = await setup({
      events: [
        { name: "a", delivery: ["webhook"] },
        { name: "b", delivery: ["poll"] },
        { name: "c", delivery: ["poll", "webhook"] },
        { delivery: ["webhook"] },
        "junk",
      ],
    });
    const sub = await subscriber.subscribe({ onEvent: () => {} });
    expect((sub.subscriptions ?? []).map((s) => s.name)).toEqual(["a", "c"]);
    expect(subs.map((s) => s.arguments)).toEqual([{}, {}]);
  });

  it("fails the subscription with the server's reason when the challenge is not echoed", async () => {
    const { subscriber } = await setup(
      {},
      // The server cannot reach this origin, so the challenge never comes back.
      { callbackOrigin: "http://127.0.0.1:9" },
    );
    await expect(subscriber.subscribe({ events: ["x"], onEvent: () => {} })).rejects.toThrow(
      /events\/subscribe failed: Callback endpoint error, code -32015, reason challenge_failed/,
    );
  });

  it.each([
    ["https://hooks.example.com", "https://hooks.example.com"],
    ["https://hooks.example.com/", "https://hooks.example.com"],
    [`https://hooks.example.com${"/".repeat(50_000)}`, "https://hooks.example.com"],
  ])("trims trailing slashes from callbackOrigin %#", async (callbackOrigin, expected) => {
    const calls: NonNullable<ServerBehavior["calls"]> = [];
    const { subscriber } = await setup({ calls }, { callbackOrigin });
    await subscriber.subscribe({ events: ["x"], onEvent: () => {} }).catch(() => undefined);
    const delivery = calls.find((c) => c.method === "events/subscribe")?.params.delivery as {
      url: string;
    };
    expect(delivery.url.startsWith(`${expected}/mcp-events/`)).toBe(true);
  });

  it("answers 404 to a non-POST or an unknown token", async () => {
    const { subs, subscriber } = await setup();
    await subscriber.subscribe({ events: ["x"], onEvent: () => {} });
    const s = subs[0] as Subscription;
    expect((await fetch(s.url)).status).toBe(404);
    const unknown = s.url.replace(/[^/]+$/, "unknown");
    expect((await fetch(unknown, { method: "POST", body: "{}" })).status).toBe(404);
  });

  it("refuses an oversized body", async () => {
    const { subs, subscriber } = await setup();
    const got: McpEventDelivery[] = [];
    await subscriber.subscribe({ events: ["x"], onEvent: (d) => void got.push(d) });
    const s = subs[0] as Subscription;
    const body = JSON.stringify({ eventId: "evt_1", name: "x", pad: "a".repeat(1024 * 1024 + 10) });
    const status = await post(s.url, s.secret, body, { subscriptionId: s.id })
      .then((r) => r.status)
      .catch(() => 413);
    expect(status).toBe(413);
    expect(got).toHaveLength(0);
  });

  it("keeps receiving after onEvent throws or rejects", async () => {
    const { subs, subscriber } = await setup();
    let calls = 0;
    await subscriber.subscribe({
      events: ["x"],
      onEvent: async () => {
        calls++;
        throw new Error("boom");
      },
    });
    const s = subs[0] as Subscription;
    expect((await sendEvent(s, {}, "evt_1")).status).toBe(200);
    expect((await sendEvent(s, {}, "evt_2")).status).toBe(200);
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toBe(2);
  });

  it("throws NetworkError on a JSON-RPC error from events/subscribe", async () => {
    const { subscriber } = await setup({ errorOn: "events/subscribe" });
    await expect(subscriber.subscribe({ events: ["x"], onEvent: () => {} })).rejects.toThrow(
      /nope, code -32602/,
    );
  });

  it.each([
    [{}],
    [{ id: "" }],
    [{ id: 5 }],
  ])("throws when events/subscribe returns no usable id %#", async (subscribeResult) => {
    const { subscriber } = await setup({ subscribeResult });
    await expect(subscriber.subscribe({ events: ["x"], onEvent: () => {} })).rejects.toThrow(
      /no subscription id for x/,
    );
  });

  it("unsubscribe sends each name, its arguments and the callback url, and stops deliveries", async () => {
    const calls: NonNullable<ServerBehavior["calls"]> = [];
    const { subs, subscriber } = await setup({ calls });
    const sub = await subscriber.subscribe({
      events: ["x", "y"],
      arguments: { k: 1 },
      onEvent: () => {},
    });
    await sub.unsubscribe();
    const s = subs[0] as Subscription;
    expect(calls.filter((c) => c.method === "events/unsubscribe").map((c) => c.params)).toEqual([
      { name: "x", arguments: { k: 1 }, delivery: { mode: "webhook", url: s.url } },
      { name: "y", arguments: { k: 1 }, delivery: { mode: "webhook", url: s.url } },
    ]);
    expect((await sendEvent(s, {})).status).toBe(404);
  });

  it("close before subscribe is a no-op and a failed unsubscribe surfaces", async () => {
    const { subscriber } = await setup({ errorOn: "events/unsubscribe" });
    await subscriber.close();
    const sub = await subscriber.subscribe({ events: ["x"], onEvent: () => {} });
    await expect(sub.unsubscribe()).rejects.toThrow(/nope/);
  });

  it("renews a subscription before the refreshBefore the server granted", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const calls: NonNullable<ServerBehavior["calls"]> = [];
    const { subscriber } = await setup({
      calls,
      refreshBefore: () => new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    });
    await subscriber.subscribe({ events: ["x"], onEvent: () => {} });
    const subscribes = () => calls.filter((c) => c.method === "events/subscribe").length;
    expect(subscribes()).toBe(1);
    // One hour granted: renewed 6 minutes (a tenth of it) before the end, not sooner.
    await vi.advanceTimersByTimeAsync(53 * 60 * 1000);
    expect(subscribes()).toBe(1);
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000);
    await vi.waitFor(() => expect(subscribes()).toBe(2));
  });

  it("rejects when the receiver cannot listen", async () => {
    const blocker = createServer();
    await new Promise<void>((r) => blocker.listen(0, "127.0.0.1", r));
    cleanup.push(() => new Promise<void>((r) => blocker.close(() => r())));
    const { port } = blocker.address() as AddressInfo;
    const { subscriber } = await setup({}, { port });
    await expect(subscriber.subscribe({ events: ["x"], onEvent: () => {} })).rejects.toThrow(
      /EADDRINUSE/,
    );
  });
});
