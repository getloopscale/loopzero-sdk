/**
 * Published as `loopzero-sdk/mcp-events`.
 *
 * Subscribe to events from an MCP server that offers the Events extension with webhook delivery
 * (SEP-3415, `io.modelcontextprotocol/events`, and the same profile as ChatGPT's MCP Events). The
 * client starts a local HTTP receiver and, for each event name, sends
 * `events/subscribe { name, arguments, delivery: { mode: "webhook", url, secret } }` with a fresh
 * `whsec_` secret. While that call is open the server POSTs a signed
 * `{ type: "verification", challenge }` to the callback, which the receiver answers with
 * `{ challenge }`. Every later POST is one event, `{ eventId, name, timestamp, data, cursor }`,
 * signed with Standard Webhooks (`webhook-id`, `webhook-timestamp`, `webhook-signature`) and
 * naming its subscription in `X-MCP-Subscription-Id`. The receiver checks the signature over the
 * raw body and the timestamp (5 minutes either way), drops a repeated `webhook-id`, and hands the
 * rest to `onEvent`. A subscription is renewed before the `refreshBefore` the server granted.
 *
 * Spec read on 2026-12-06: https://modelcontextprotocol.io/seps/3415-events-extension and
 * https://developers.openai.com/plugins/build/mcp-events. The wire shapes in the tests were
 * recorded from `mcp-webhook-events` 0.2.0, a server on the official Python SDK.
 *
 * Not covered: poll and push delivery, replay cursors, and the `Mcp-Method` / `Mcp-Name` headers of
 * the 2026-07-28 transport, which this client does not negotiate.
 */
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { NetworkError } from "./errors.js";
import { createMcpClient, type McpClient } from "./internal/mcp/client.js";
import {
  MCP_EVENT_SUBSCRIPTION_HEADER,
  type McpEventCallback,
  type McpEventDelivery,
  receiveMcpEvent,
} from "./internal/mcp/event-receiver.js";
import { createMcpEventSecret } from "./internal/mcp/event-signatures.js";
import type { McpHttpServerConfig } from "./types/mcp.js";

export {
  createMcpEventSecret,
  MCP_EVENT_SIGNATURE_HEADER,
  MCP_EVENT_TIMESTAMP_TOLERANCE_SECONDS,
  type McpEventSignatureHeaders,
  type McpEventWebhookCheck,
  signMcpEvent,
  signMcpEventWebhook,
  verifyMcpEventSignature,
  verifyMcpEventWebhook,
} from "./internal/mcp/event-signatures.js";
export { MCP_EVENT_SUBSCRIPTION_HEADER, type McpEventDelivery };

/** Renew this long before `refreshBefore`, or a tenth of the time left when that is shorter. */
const REFRESH_MARGIN_MS = 10 * 60 * 1000;
/** The shortest wait before a renewal, and the wait before retrying a failed one. */
const MIN_REFRESH_DELAY_MS = 30 * 1000;
/** `setTimeout` takes at most a signed 32-bit number of milliseconds. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** Options for `createMcpEventSubscriber`. */
export interface McpEventSubscriberOptions {
  /** The MCP server (Streamable HTTP). */
  server: McpHttpServerConfig;
  /** Name used in errors. Default `"mcp-events"`. */
  name?: string;
  /**
   * Public origin the MCP server can reach the receiver at (e.g. `https://hooks.example.com`).
   * A server that follows the extension accepts only HTTPS callbacks on public addresses.
   * Default: `http://127.0.0.1:<port>`.
   */
  callbackOrigin?: string;
  /** Interface the receiver binds to. Default `127.0.0.1`. */
  host?: string;
  /** Port the receiver binds to. Default 0 (ephemeral). */
  port?: number;
  /** Injected fetch for the MCP transport. */
  fetch?: typeof fetch;
}

/** Options for `McpEventSubscriber.subscribe`. */
export interface McpEventSubscribeOptions {
  /**
   * Event names to subscribe to, one subscription each. Omitted: every event the server lists
   * (`events/list`) with webhook delivery.
   */
  events?: string[];
  /** The `arguments` sent with each subscription, checked by the server against the event's `inputSchema`. Default `{}`. */
  arguments?: Record<string, unknown>;
  /** Called for each authenticated delivery. */
  onEvent: (delivery: McpEventDelivery) => void | Promise<void>;
  /** Called when renewing a subscription fails; it is retried until its grant runs out. */
  onError?: (error: Error) => void;
}

/** One event subscription the server granted. */
export interface McpEventSubscriptionGrant {
  name: string;
  /** The id the server derived for it. */
  id: string;
  /** When it has to be renewed, as the server said; `undefined` for no expiry. */
  refreshBefore: string | undefined;
}

/** Live subscriptions; call `unsubscribe()` to stop receiving deliveries. */
export interface McpEventSubscription {
  /**
   * Id of the first subscription granted.
   *
   * @deprecated The server grants one subscription per event name; read `subscriptions`.
   */
  subscriptionId: string;
  /** One entry per event name, in the order subscribed. Always set by `McpEventSubscriber`. */
  readonly subscriptions?: readonly McpEventSubscriptionGrant[];
  unsubscribe(): Promise<void>;
}

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === "/") end--;
  return value.slice(0, end);
}

function rpcError(method: string, error: { code?: unknown; message?: unknown; data?: unknown }) {
  const reason =
    typeof error.data === "object" && error.data !== null
      ? (error.data as { reason?: unknown }).reason
      : undefined;
  const detail = [
    typeof error.message === "string" ? error.message : "error",
    typeof error.code === "number" ? `code ${error.code}` : undefined,
    typeof reason === "string" ? `reason ${reason}` : undefined,
  ]
    .filter((part) => part !== undefined)
    .join(", ");
  return new NetworkError(`MCP ${method} failed: ${detail}`, { code: "mcp_http_error" });
}

/** Milliseconds until a grant should be renewed, or `undefined` for one that never expires. */
function refreshDelay(refreshBefore: string | undefined, now: number): number | undefined {
  if (refreshBefore === undefined) return undefined;
  const until = Date.parse(refreshBefore);
  if (Number.isNaN(until)) return undefined;
  const left = until - now;
  return Math.min(
    MAX_TIMER_MS,
    Math.max(MIN_REFRESH_DELAY_MS, left - Math.min(REFRESH_MARGIN_MS, left / 10)),
  );
}

type Rpc = (method: string, params: Record<string, unknown>) => Promise<unknown>;

/** What a subscriber keeps per receiver: callbacks by URL token, and the pending renewals. */
interface Registry {
  readonly callbacks: Map<string, McpEventCallback>;
  readonly timers: Set<NodeJS.Timeout>;
}

/** The names `events/list` gives with webhook delivery. */
async function webhookEvents(rpc: Rpc): Promise<string[]> {
  const result = (await rpc("events/list", {})) as { events?: unknown } | undefined;
  const events = Array.isArray(result?.events) ? result.events : [];
  return events
    .filter(
      (event): event is { name: string; delivery?: unknown } =>
        typeof event === "object" &&
        event !== null &&
        typeof (event as { name?: unknown }).name === "string",
    )
    .filter((event) => !Array.isArray(event.delivery) || event.delivery.includes("webhook"))
    .map((event) => event.name);
}

/** Where and how each name of one `subscribe` call is subscribed. */
interface Target {
  readonly args: Record<string, unknown>;
  readonly url: string;
  readonly callback: McpEventCallback;
}

async function subscribeOne(
  rpc: Rpc,
  name: string,
  target: Target,
): Promise<McpEventSubscriptionGrant> {
  const { args, url, callback } = target;
  const result = (await rpc("events/subscribe", {
    name,
    arguments: args,
    delivery: { mode: "webhook", url, secret: callback.secret },
  })) as { id?: unknown; refreshBefore?: unknown } | undefined;
  if (typeof result?.id !== "string" || result.id === "") {
    throw new NetworkError(`MCP events/subscribe returned no subscription id for ${name}`, {
      code: "mcp_http_error",
    });
  }
  callback.ids.add(result.id);
  const refreshBefore = typeof result.refreshBefore === "string" ? result.refreshBefore : undefined;
  return { name, id: result.id, refreshBefore };
}

function schedule(registry: Registry, delay: number, run: () => void): void {
  const timer = setTimeout(() => {
    registry.timers.delete(timer);
    run();
  }, delay);
  timer.unref();
  registry.timers.add(timer);
}

interface Renewal {
  readonly registry: Registry;
  readonly renew: () => Promise<McpEventSubscriptionGrant>;
  /** False once the subscription was cancelled or the subscriber closed. */
  readonly live: () => boolean;
  readonly onError: ((error: Error) => void) | undefined;
}

/** Renews `grant` before its `refreshBefore`, retrying a failed renewal until it runs out. */
function keepAlive(grant: McpEventSubscriptionGrant, renewal: Renewal): void {
  const delay = refreshDelay(grant.refreshBefore, Date.now());
  if (delay === undefined) return;
  schedule(renewal.registry, delay, () => {
    if (!renewal.live()) return;
    renewal.renew().then(
      (renewed) => keepAlive(renewed, renewal),
      (error: unknown) => {
        renewal.onError?.(error instanceof Error ? error : new Error(String(error)));
        const until =
          grant.refreshBefore === undefined ? Number.NaN : Date.parse(grant.refreshBefore);
        if (until > Date.now() + MIN_REFRESH_DELAY_MS) {
          schedule(renewal.registry, MIN_REFRESH_DELAY_MS, () => {
            if (renewal.live()) keepAlive(grant, renewal);
          });
        }
      },
    );
  });
}

/** Subscribes to events from one MCP server through a local webhook receiver. */
export class McpEventSubscriber {
  private readonly options: McpEventSubscriberOptions;
  private readonly client: McpClient;
  private readonly registry: Registry = { callbacks: new Map(), timers: new Set() };
  private httpServer: Server | undefined;
  private origin = "";
  private ready = false;

  constructor(options: McpEventSubscriberOptions) {
    this.options = options;
    this.client = createMcpClient(options.name ?? "mcp-events", options.server, options.fetch);
  }

  private async rpc(method: string, params: Record<string, unknown>): Promise<unknown> {
    const message = (await this.client.call?.(method, params)) as
      | { result?: unknown; error?: { code?: unknown; message?: unknown; data?: unknown } }
      | undefined;
    if (message?.error !== undefined) throw rpcError(method, message.error);
    return message?.result;
  }

  private async start(): Promise<void> {
    if (this.ready) return;
    const server = createServer((req, res) => this.receive(req, res));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.options.port ?? 0, this.options.host ?? "127.0.0.1", resolve);
    });
    this.httpServer = server;
    const { port } = server.address() as AddressInfo;
    this.origin = trimTrailingSlashes(this.options.callbackOrigin ?? `http://127.0.0.1:${port}`);
    await this.client.initialize();
    this.ready = true;
  }

  private receive(req: IncomingMessage, res: ServerResponse): void {
    receiveMcpEvent(req, res, this.registry.callbacks);
  }

  async subscribe(options: McpEventSubscribeOptions): Promise<McpEventSubscription> {
    await this.start();
    const rpc: Rpc = (method, params) => this.rpc(method, params);
    const names = options.events ?? (await webhookEvents(rpc));
    const args = options.arguments ?? {};
    const token = randomBytes(16).toString("hex");
    const url = `${this.origin}/mcp-events/${token}`;
    const callback: McpEventCallback = {
      secret: createMcpEventSecret(),
      ids: new Set(),
      pending: names.length,
      seen: [],
      onEvent: options.onEvent,
    };
    const { callbacks } = this.registry;
    callbacks.set(token, callback);
    const target: Target = { args, url, callback };
    const live = () => callbacks.get(token) === callback;
    const grants: McpEventSubscriptionGrant[] = [];
    try {
      for (const name of names) {
        const grant = await subscribeOne(rpc, name, target);
        callback.pending--;
        grants.push(grant);
        keepAlive(grant, {
          registry: this.registry,
          renew: () => subscribeOne(rpc, name, target),
          live,
          onError: options.onError,
        });
      }
    } catch (error) {
      callbacks.delete(token);
      throw error;
    }
    return {
      subscriptionId: grants[0]?.id ?? "",
      subscriptions: grants,
      unsubscribe: async () => {
        callbacks.delete(token);
        for (const { name } of grants) {
          await rpc("events/unsubscribe", {
            name,
            arguments: args,
            delivery: { mode: "webhook", url },
          });
        }
      },
    };
  }

  async close(): Promise<void> {
    const { callbacks, timers } = this.registry;
    callbacks.clear();
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    const server = this.httpServer;
    this.httpServer = undefined;
    this.ready = false;
    await this.client.close();
    if (server !== undefined) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
  }
}

/** Create a subscriber for one MCP server. Call `close()` when done. */
export function createMcpEventSubscriber(options: McpEventSubscriberOptions): McpEventSubscriber {
  return new McpEventSubscriber(options);
}
