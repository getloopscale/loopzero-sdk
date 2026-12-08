/**
 * Delivery signatures for `loopzero-sdk/mcp-events`: Standard Webhooks, which the MCP Events
 * extension uses, and the deprecated `sha256=` header of the first version of that entry point.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Header the first version of this module signed deliveries with. No server that follows the
 * extension sends it.
 *
 * @deprecated Deliveries are signed with Standard Webhooks headers; see `verifyMcpEventWebhook`.
 */
export const MCP_EVENT_SIGNATURE_HEADER = "x-mcp-signature";

/** How far `webhook-timestamp` may be from the receiver's clock, either way. */
export const MCP_EVENT_TIMESTAMP_TOLERANCE_SECONDS = 5 * 60;

/**
 * The Standard Webhooks signature of one message, `v1,<base64 HMAC-SHA256>` over
 * `<id>.<timestamp>.<body>`, keyed by the bytes after `whsec_`.
 */
export function signMcpEventWebhook(
  secret: string,
  id: string,
  timestamp: number | string,
  body: string | Buffer,
): string {
  const hmac = createHmac("sha256", secretKey(secret));
  hmac.update(`${id}.${timestamp}.`);
  hmac.update(body);
  return `v1,${hmac.digest("base64")}`;
}

/** The headers a delivery carries, read from a request. */
export interface McpEventSignatureHeaders {
  id: string | undefined;
  timestamp: string | undefined;
  signature: string | undefined;
}

/** The clock `verifyMcpEventWebhook` checks a timestamp against. */
export interface McpEventWebhookCheck {
  /** Default: the current time. */
  nowSeconds?: number;
  /** Default `MCP_EVENT_TIMESTAMP_TOLERANCE_SECONDS`. */
  toleranceSeconds?: number;
}

/**
 * True when one of the space-separated `v1,` values in `signature` matches `body` (compared in
 * constant time) and the timestamp is within `toleranceSeconds` of `nowSeconds`.
 */
export function verifyMcpEventWebhook(
  secret: string,
  body: string | Buffer,
  headers: McpEventSignatureHeaders,
  options: McpEventWebhookCheck = {},
): boolean {
  const { id, timestamp, signature } = headers;
  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const toleranceSeconds = options.toleranceSeconds ?? MCP_EVENT_TIMESTAMP_TOLERANCE_SECONDS;
  if (id === undefined || id === "" || timestamp === undefined || signature === undefined) {
    return false;
  }
  if (!/^\d+$/.test(timestamp)) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > toleranceSeconds) return false;
  const expected = Buffer.from(signMcpEventWebhook(secret, id, timestamp, body));
  return signature.split(" ").some((given) => {
    const candidate = Buffer.from(given);
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  });
}

/**
 * Signature header value (`sha256=<hex>`) for `body`, in the format the first version of this
 * module used.
 *
 * @deprecated No server that follows the extension signs this way. Use `signMcpEventWebhook`.
 */
export function signMcpEvent(secret: string, body: string | Buffer): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

/**
 * Constant-time check of a `sha256=<hex>` signature header against the body.
 *
 * @deprecated No server that follows the extension signs this way. Use `verifyMcpEventWebhook`.
 */
export function verifyMcpEventSignature(
  secret: string,
  body: string | Buffer,
  signature: string | undefined,
): boolean {
  if (signature === undefined) return false;
  const expected = Buffer.from(signMcpEvent(secret, body));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** A fresh `whsec_` secret: 32 random bytes, inside the 24 to 64 bytes the extension allows. */
export function createMcpEventSecret(): string {
  return `whsec_${randomBytes(32).toString("base64")}`;
}

function secretKey(secret: string): Buffer {
  return Buffer.from(
    secret.startsWith("whsec_") ? secret.slice("whsec_".length) : secret,
    "base64",
  );
}
