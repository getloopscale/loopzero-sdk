/** The webhook receiver behind `loopzero-sdk/mcp-events`: one callback per subscribe call. */
import type { IncomingMessage, ServerResponse } from "node:http";
import { verifyMcpEventWebhook } from "./event-signatures.js";

/** Header naming the subscription a delivery belongs to. */
export const MCP_EVENT_SUBSCRIPTION_HEADER = "x-mcp-subscription-id";

const MAX_BODY_BYTES = 1024 * 1024;
/** `webhook-id`s remembered per callback, to drop a retried delivery that was already handled. */
const SEEN_IDS = 1000;

/** One authenticated event delivery. */
export interface McpEventDelivery {
  /** Id of the subscription the server delivered this event for (`X-MCP-Subscription-Id`). */
  subscriptionId: string;
  /**
   * The parsed JSON body: `eventId`, `name`, `timestamp`, `data` and `cursor`, intact. The
   * receiver hands over only bodies whose `eventId` and `name` are strings.
   */
  event: Record<string, unknown>;
}

export interface McpEventCallback {
  readonly secret: string;
  /** Subscription ids the server granted for this callback. */
  readonly ids: Set<string>;
  /** Names still waiting for their `events/subscribe` answer. */
  pending: number;
  readonly seen: string[];
  readonly onEvent: (delivery: McpEventDelivery) => void | Promise<void>;
}

function header(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return typeof value === "string" ? value : undefined;
}

function parseJson(body: Buffer): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(body.toString("utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function json(res: ServerResponse, status: number, value?: unknown): void {
  if (value === undefined) {
    res.writeHead(status).end();
    return;
  }
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
}

/** One POST to a callback URL. */
interface Post {
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
  readonly callback: McpEventCallback;
}

/** True the first time `id` is seen on this callback; remembers the last `SEEN_IDS`. */
function firstSighting(callback: McpEventCallback, id: string): boolean {
  if (callback.seen.includes(id)) return false;
  callback.seen.push(id);
  if (callback.seen.length > SEEN_IDS) callback.seen.shift();
  return true;
}

/** Answers one event body whose signature already checked out. */
function handleEvent(message: Record<string, unknown>, webhookId: string, post: Post): void {
  const { req, res, callback } = post;
  const subscriptionId = header(req, MCP_EVENT_SUBSCRIPTION_HEADER);
  if (
    subscriptionId === undefined ||
    typeof message.eventId !== "string" ||
    typeof message.name !== "string"
  ) {
    json(res, 400);
    return;
  }
  if (!callback.ids.has(subscriptionId)) {
    // An event can overtake the `events/subscribe` answer; 503 asks the server to retry it.
    json(res, callback.pending > 0 ? 503 : 404);
    return;
  }
  json(res, 200, {});
  if (!firstSighting(callback, webhookId)) return;
  Promise.resolve(callback.onEvent({ subscriptionId, event: message })).catch(() => undefined);
}

function handleBody(body: Buffer, post: Post): void {
  const { req, res, callback } = post;
  const id = header(req, "webhook-id");
  const signed = verifyMcpEventWebhook(callback.secret, body, {
    id,
    timestamp: header(req, "webhook-timestamp"),
    signature: header(req, "webhook-signature"),
  });
  const message = signed ? parseJson(body) : undefined;
  if (!signed || id === undefined) json(res, 401);
  else if (message === undefined) json(res, 400);
  else if (message.type !== "verification") handleEvent(message, id, post);
  // Answered while `events/subscribe` is still open, before the id is known.
  else if (typeof message.challenge !== "string") json(res, 400);
  else json(res, 200, { challenge: message.challenge });
}

/**
 * Answers one request to the receiver: 404 unless it is a POST to a live callback token, 413 past
 * 1 MiB, else the body is checked and handed on.
 */
export function receiveMcpEvent(
  req: IncomingMessage,
  res: ServerResponse,
  callbacks: ReadonlyMap<string, McpEventCallback>,
): void {
  const token = (req.url ?? "").split("?")[0]?.split("/").pop() ?? "";
  const callback = callbacks.get(token);
  if (req.method !== "POST" || callback === undefined) {
    json(res, 404);
    return;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  req.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      json(res, 413);
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });
  req.on("end", () => {
    if (size <= MAX_BODY_BYTES) handleBody(Buffer.concat(chunks), { req, res, callback });
  });
}
