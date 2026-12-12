/**
 * The Muse Session Protocol (MSP) v1 as the Muse Code provider speaks it: the wire shapes read from
 * `muse serve`, the typed errors each failure maps to, and {@link MuseConnection}, one JSON-RPC
 * conversation bounded by the turn deadline. The client that drives a turn lives in `muse.ts`.
 *
 * Internal module, not part of the public API.
 */

import { randomBytes } from "node:crypto";

import { AgentRunError, AuthenticationError } from "../../errors.js";
import type { MuseSession } from "./muse-transport.js";

/** The provider name every Muse error carries. */
export const MUSE_PROVIDER = "meta";
const QUOTED_LINE_MAX_CHARS = 300;

/** JSON-RPC error kinds that mean the request itself was wrong (MSP error table, SS1.6). */
const REQUEST_ERROR_KINDS = new Set([
  "parseError",
  "invalidRequest",
  "methodNotFound",
  "invalidParams",
  "experimentalRequired",
  "notInitialized",
  "alreadyInitialized",
]);

function notSignedIn(message: string): AuthenticationError {
  return new AuthenticationError(
    `Muse Code is not signed in (${message}). Sign in with the Muse CLI, then retry.`,
    { code: "muse_not_signed_in" },
  );
}

function quote(line: string): string {
  return line.length <= QUOTED_LINE_MAX_CHARS ? line : `${line.slice(0, QUOTED_LINE_MAX_CHARS)}…`;
}

/** RFC 9562 UUIDv7: MSP requires one as every command's idempotency handle. */
export function museCommandId(now: number = Date.now()): string {
  const bytes = randomBytes(16);
  let ms = BigInt(now);
  for (let i = 5; i >= 0; i--) {
    bytes[i] = Number(ms & 0xffn);
    ms >>= 8n;
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x70;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// ── Wire shapes read from Muse (MSP v1, the subset this client consumes) ─────────────────────────

interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: { kind?: string; retryable?: boolean };
}

export interface InboundMessage {
  jsonrpc?: unknown;
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: JsonRpcErrorObject;
}

export interface MuseItem {
  itemId: string;
  kind: string;
  text?: string;
  messagePhase?: string;
}

export interface TurnCompletedParams {
  turnId: string;
  terminal: string;
  reason?: string;
  error?: { kind: string; message: string; retryable: boolean; quota?: unknown };
  usage?: { inputTokens: number; outputTokens: number; reasoningTokens?: number };
}

export interface ApprovalRequestParams {
  approvalId: string;
  sessionId: string;
  toolName: string;
  rawArgs: string;
  currentRequirementId: unknown;
  availableChoices: Array<{ choiceId: string; decision: string }>;
}

export function protocolViolation(line: string, why: string): AgentRunError {
  return new AgentRunError(
    `Muse sent a reply that is not a JSON-RPC 2.0 message (${why}): ${quote(line)}`,
    {
      code: "server_error",
      provider: MUSE_PROVIDER,
      raw: quote(line),
      retriable: false,
    },
  );
}

function parseInbound(line: string): InboundMessage {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw protocolViolation(line, "not JSON");
  }
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    (parsed as InboundMessage).jsonrpc !== "2.0"
  ) {
    throw protocolViolation(line, 'no "jsonrpc": "2.0" member');
  }
  return parsed as InboundMessage;
}

function rejectedRequest(method: string, error: JsonRpcErrorObject, line: string): AgentRunError {
  const kind = error.data?.kind;
  return new AgentRunError(
    `Muse rejected ${method}: ${error.message} (JSON-RPC ${error.code}${kind === undefined ? "" : `, ${kind}`})`,
    {
      code:
        kind !== undefined && REQUEST_ERROR_KINDS.has(kind) ? "invalid_request" : "server_error",
      provider: MUSE_PROVIDER,
      raw: quote(line),
      retriable: error.data?.retryable === true,
    },
  );
}

const QUOTA_MESSAGE = /billing_error|\bAPI error 402\b/;

export function failedTurn(params: TurnCompletedParams): Error {
  const error = params.error;
  const message = error?.message ?? params.reason ?? "no reason given";
  if (error?.kind === "authRequired") return notSignedIn(message);
  const code =
    error?.quota !== undefined || QUOTA_MESSAGE.test(message)
      ? "quota_exceeded"
      : error?.kind === "contextOverflow"
        ? "context_too_long"
        : error?.kind === "configError"
          ? "invalid_request"
          : "server_error";
  return new AgentRunError(`Muse turn failed (${error?.kind ?? params.terminal}): ${message}`, {
    code,
    provider: MUSE_PROVIDER,
    retriable: error?.retryable === true,
  });
}

export function approvalInput(rawArgs: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(rawArgs);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Muse documents `rawArgs` as "usually JSON": a non-JSON value reaches the caller verbatim below.
  }
  return { rawArgs };
}

function closedEarly(): AgentRunError {
  return new AgentRunError("Muse closed the session before the turn ended.", {
    code: "provider_unreachable",
    provider: MUSE_PROVIDER,
    retriable: true,
  });
}

/**
 * One JSON-RPC conversation over a {@link MuseSession}, with every read bounded by the turn deadline.
 * Server notifications that arrive while a request waits for its answer are kept, in order, for the
 * turn loop.
 */
export class MuseConnection {
  private readonly iterator: AsyncIterator<string>;
  private readonly backlog: Array<{ message: InboundMessage; line: string }> = [];
  private readonly methodsById = new Map<number, string>();
  private nextId = 1;
  private readonly deadline: Promise<never>;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly session: MuseSession,
    timeoutMs: number,
  ) {
    this.iterator = session.lines[Symbol.asyncIterator]();
    this.deadline = new Promise<never>((_, reject) => {
      this.timer = setTimeout(() => {
        reject(
          new AgentRunError(`Muse did not finish the turn within ${timeoutMs} ms.`, {
            code: "timeout",
            provider: MUSE_PROVIDER,
            retriable: false,
          }),
        );
      }, timeoutMs);
    });
    // The deadline is raced on every read; a turn that ends first must not leave it unobserved.
    this.deadline.catch(() => {});
  }

  dispose(): void {
    clearTimeout(this.timer);
  }

  notify(method: string, params?: Record<string, unknown>): void {
    this.session.send(
      params === undefined ? { jsonrpc: "2.0", method } : { jsonrpc: "2.0", method, params },
    );
  }

  /** Sends a request without waiting; its error answer, if any, fails the turn when it is read. */
  send(method: string, params: Record<string, unknown>): number {
    const id = this.nextId++;
    this.methodsById.set(id, method);
    this.session.send({ jsonrpc: "2.0", id, method, params });
    return id;
  }

  respond(id: number | string, result: Record<string, unknown>): void {
    this.session.send({ jsonrpc: "2.0", id, result });
  }

  async request(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = this.send(method, params);
    for (;;) {
      const next = await this.readFromWire();
      if (next.message.id === id && next.message.method === undefined) {
        this.methodsById.delete(id);
        if (next.message.error !== undefined)
          throw rejectedRequest(method, next.message.error, next.line);
        return next.message.result ?? {};
      }
      this.throwIfError(next);
      this.backlog.push(next);
    }
  }

  /** The next message for the turn loop: a kept notification first, then the wire. */
  async next(): Promise<InboundMessage> {
    const kept = this.backlog.shift();
    if (kept !== undefined) return kept.message;
    const read = await this.readFromWire();
    this.throwIfError(read);
    return read.message;
  }

  private throwIfError(read: { message: InboundMessage; line: string }): void {
    const { message, line } = read;
    if (message.error === undefined) return;
    const method =
      typeof message.id === "number"
        ? (this.methodsById.get(message.id) ?? "a request")
        : "a request";
    throw rejectedRequest(method, message.error, line);
  }

  private async readFromWire(): Promise<{ message: InboundMessage; line: string }> {
    const r = await Promise.race([this.iterator.next(), this.deadline]);
    if (r.done === true) throw closedEarly();
    return { message: parseInbound(r.value), line: r.value };
  }
}
