/**
 * Subscription runtime (G8 internal) — `loopzero-sdk`.
 *
 * Per ADR D422 (Form 4 Hybrid). Hosts registered {@link SubscriptionDescriptor}
 * + dispatches incoming subscription requests across SSE / WS transports.
 *
 * Internal module, not part of the public API.
 */

import { LoopZeroAgentError } from "../../errors.js";
import {
  isTrackedEnvelope,
  tracked as makeTracked,
  type SubscriptionCtx,
  type SubscriptionDescriptor,
  SubscriptionError,
  SubscriptionInputError,
  type SubscriptionTransport,
  type TrackedEnvelope,
} from "../types.js";
import { encodeSseChunk } from "./sse-encoder.js";

/**
 * Wire format used by the WS transport. Mirrors SSE chunk shape so encoder/decoder
 * stay symmetric across transports. Per ADR D424 the WS payload is JSON-encoded.
 *
 * @internal
 */
export interface WireFrame {
  readonly type: "data" | "tracked" | "end" | "error";
  readonly id?: string;
  readonly data?: unknown;
  readonly error?: { message: string; code?: string };
}

/**
 * Build an error frame that carries the cause's CODE, not only its sentence.
 *
 * `WireFrame.error.code` was declared here and written by nobody: all three producers sent
 * `{ message }`, and the WS client turned every inbound error into one `ws_server_error`. So a
 * subsystem that defines coded errors on purpose — `subscription_input_invalid`,
 * `subscription_disconnected` — collapsed all of them to a single code at the wire, and the real
 * reason survived only as interpolated English inside a message.
 *
 * A shared builder rather than three literals, because a declared-and-never-written field is exactly
 * what happens when each site decides for itself.
 */
export function errorFrame(cause: unknown): WireFrame {
  const message = cause instanceof Error ? cause.message : String(cause);
  const code = cause instanceof LoopZeroAgentError ? cause.code : undefined;
  return { type: "error", error: { message, ...(code === undefined ? {} : { code }) } };
}

/**
 * Options consumed by {@link SubscriptionRuntime.dispatch}.
 *
 * @internal
 */
export interface DispatchOptions {
  /** Subscription name (matches descriptor.name OR scanner-derived path slug). */
  readonly name: string;
  /** Raw input from the client (validated by descriptor.input.safeParse). */
  readonly rawInput: unknown;
  /** Transport selected for this dispatch. */
  readonly transport: Exclude<SubscriptionTransport, "auto">;
  /** Resume token forwarded from client (if any). */
  readonly lastEventId?: string;
  /** Stable connection identifier (per-WS-socket or per-SSE-request). */
  readonly connectionId: string;
  /** Cancellation signal. Fires on client disconnect. */
  readonly signal: AbortSignal;
  /** Disconnect hook surfaced via SubscriptionCtx. */
  readonly disconnect: (code?: number, reason?: string) => void;
}

/**
 * Outcome of a dispatch call. Returns a ReadableStream<Uint8Array> for SSE
 * transport OR a WS frame async iterable for WS transport.
 *
 * @internal
 */
export type DispatchResult =
  | { transport: "sse"; stream: ReadableStream<Uint8Array> }
  | { transport: "ws"; iterable: AsyncIterable<WireFrame> };

/**
 * In-process registry + dispatcher for subscriptions.
 *
 * @internal
 */
export class SubscriptionRuntime {
  private readonly registry = new Map<string, SubscriptionDescriptor<unknown, unknown>>();
  private activeCount = 0;

  /** Register a subscription descriptor under `name` (or descriptor.name). */
  register<TInput, TOutput>(
    name: string,
    descriptor: SubscriptionDescriptor<TInput, TOutput>,
  ): void {
    if (this.registry.has(name)) {
      throw new SubscriptionError(`Subscription already registered: ${name}`, {
        code: "subscription_duplicate",
      });
    }
    this.registry.set(name, descriptor as SubscriptionDescriptor<unknown, unknown>);
  }

  /** Remove a registered subscription. */
  unregister(name: string): boolean {
    return this.registry.delete(name);
  }

  /** Look up a descriptor by name (test/debug helper). */
  get(name: string): SubscriptionDescriptor<unknown, unknown> | undefined {
    return this.registry.get(name);
  }

  /** Active dispatch count for ops visibility. */
  getActiveConnectionCount(): number {
    return this.activeCount;
  }

  /**
   * Dispatch an incoming subscription request. Validates input, invokes the
   * handler, encodes outputs per the selected transport.
   */
  dispatch(opts: DispatchOptions): DispatchResult {
    const descriptor = this.registry.get(opts.name);
    if (descriptor === undefined) {
      throw new SubscriptionError(`Unknown subscription: ${opts.name}`, {
        code: "subscription_not_found",
      });
    }
    const parsed = descriptor.input.safeParse(opts.rawInput);
    if (!parsed.success) {
      throw new SubscriptionInputError(`Invalid input for subscription: ${opts.name}`, {
        issues: parsed.error,
      });
    }
    const ctx: SubscriptionCtx = {
      ...(opts.lastEventId !== undefined ? { lastEventId: opts.lastEventId } : {}),
      signal: opts.signal,
      connectionId: opts.connectionId,
      disconnect: opts.disconnect,
      tracked: <TPayload>(id: string, payload: TPayload) => makeTracked(id, payload),
    };
    const iterator = descriptor.handler(parsed.data, ctx);
    this.activeCount++;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.activeCount = Math.max(0, this.activeCount - 1);
    };
    if (opts.transport === "sse") {
      return { transport: "sse", stream: encodeSseStream(iterator, opts.signal, release) };
    }
    return { transport: "ws", iterable: encodeWsIterable(iterator, opts.signal, release) };
  }
}

/** What a handler produced, in the order the transports encode it. */
type HandlerOutcome =
  | { readonly kind: "value"; readonly value: unknown }
  | { readonly kind: "end" }
  | { readonly kind: "error"; readonly cause: unknown };

/**
 * Run the handler until it finishes or the subscription is cancelled (client gone,
 * `ctx.disconnect()`, server shutdown). A cancelled subscription stops at the next value the handler
 * yields: that value is dropped, the handler is returned, and neither `end` nor `error` follows,
 * because the stream did not complete and nobody is left to receive it.
 */
async function* runHandler(
  iterator: AsyncGenerator<unknown, void, void>,
  stopped: () => boolean,
): AsyncGenerator<HandlerOutcome, void, void> {
  try {
    for await (const value of iterator) {
      if (stopped()) return;
      yield { kind: "value", value };
    }
  } catch (cause) {
    if (!stopped()) yield { kind: "error", cause };
    return;
  }
  if (!stopped()) yield { kind: "end" };
}

function encodeSseStream(
  iterator: AsyncGenerator<unknown, void, void>,
  signal: AbortSignal,
  release: () => void,
): ReadableStream<Uint8Array> {
  let cancelled = false;
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        // Emit the `connected` event so clients can detect handshake completion
        controller.enqueue(encodeSseChunk({ event: "connected", data: "" }));
        for await (const outcome of runHandler(iterator, () => cancelled || signal.aborted)) {
          controller.enqueue(encodeSseChunk(toSseChunk(outcome)));
        }
      } finally {
        release();
        if (!cancelled) controller.close();
      }
    },
    cancel() {
      cancelled = true;
      release();
    },
  });
}

function toSseChunk(outcome: HandlerOutcome): {
  event?: string;
  data: string;
  id?: string;
} {
  if (outcome.kind === "end") return { event: "end", data: "" };
  if (outcome.kind === "error") {
    const message = outcome.cause instanceof Error ? outcome.cause.message : String(outcome.cause);
    return { event: "error", data: JSON.stringify({ message }) };
  }
  if (isTrackedEnvelope(outcome.value)) {
    const [id, payload] = outcome.value as TrackedEnvelope<unknown>;
    return { event: "message", id, data: JSON.stringify(payload) };
  }
  return { event: "message", data: JSON.stringify(outcome.value) };
}

async function* encodeWsIterable(
  iterator: AsyncGenerator<unknown, void, void>,
  signal: AbortSignal,
  release: () => void,
): AsyncIterable<WireFrame> {
  try {
    for await (const outcome of runHandler(iterator, () => signal.aborted)) {
      yield toWireFrame(outcome);
    }
  } finally {
    release();
  }
}

function toWireFrame(outcome: HandlerOutcome): WireFrame {
  if (outcome.kind === "end") return { type: "end" };
  if (outcome.kind === "error") return errorFrame(outcome.cause);
  if (isTrackedEnvelope(outcome.value)) {
    const [id, payload] = outcome.value as TrackedEnvelope<unknown>;
    return { type: "tracked", id, data: payload };
  }
  return { type: "data", data: outcome.value };
}
