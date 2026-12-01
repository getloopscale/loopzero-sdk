/**
 * Fake `muse serve` hosts for `MuseClient` tests: one that replays a recorded MSP session, and one
 * whose answers a test scripts. Both implement the client's own `MuseTransport` / `MuseSession`
 * types, so a change to that contract fails `tsc` here.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import type {
  MuseOutboundMessage,
  MuseSession,
  MuseTransport,
} from "../../src/internal/llm/muse-transport.js";

const FIXTURES = join(import.meta.dirname, "../fixtures/muse-serve-recordings-2026-12-01");

export const SESSION_ID = "01a23285-202e-7b91-aee5-7faf897138f7";
export const TURN_ID = "01a23285-237f-7fb4-b578-fe9b17847b22";

export interface RecordedEntry {
  from: "client" | "server";
  message?: Record<string, unknown>;
  raw?: string;
}

export interface Recording {
  recorded: string;
  muse: string;
  exchange: RecordedEntry[];
}

export type HostReply = Record<string, unknown> | string;

export function loadRecording(file: string): Recording {
  return JSON.parse(readFileSync(join(FIXTURES, file), "utf8")) as Recording;
}

/** An async line source the fakes push into. */
class Pipe {
  private readonly items: string[] = [];
  private wake: (() => void) | undefined;
  private ended = false;
  private failure: unknown;

  push(line: string): void {
    this.items.push(line);
    this.wake?.();
  }

  end(failure?: unknown): void {
    this.ended = true;
    this.failure = failure;
    this.wake?.();
  }

  async *drain(): AsyncGenerator<string, void, void> {
    for (;;) {
      const next = this.items.shift();
      if (next !== undefined) {
        yield next;
        continue;
      }
      if (this.ended) break;
      await new Promise<void>((r) => {
        this.wake = r;
      });
    }
    if (this.failure !== undefined) throw this.failure;
  }
}

/** A fake host whose answer to each client message is computed by `answer`. */
export function scripted(answer: (m: MuseOutboundMessage) => HostReply[]): {
  transport: MuseTransport;
  sent: MuseOutboundMessage[];
} {
  const sent: MuseOutboundMessage[] = [];
  const transport: MuseTransport = {
    open: async (): Promise<MuseSession> => {
      const pipe = new Pipe();
      return {
        send: (m) => {
          sent.push(m);
          for (const out of answer(m)) {
            pipe.push(typeof out === "string" ? out : JSON.stringify(out));
          }
        },
        close: () => pipe.end(),
        lines: { [Symbol.asyncIterator]: () => pipe.drain() },
      };
    },
  };
  return { transport, sent };
}

/**
 * Answers each request the client sends with what Muse sent after the same method in the
 * recording, the response's id rewritten to the client's. A method the recording never saw fails
 * the turn, so a client that drifts from the recorded protocol cannot pass.
 */
export function replay(recording: Recording): {
  transport: MuseTransport;
  sent: MuseOutboundMessage[];
} {
  let cursor = 0;
  return scripted((m) => {
    if (!("method" in m)) return [];
    const at = recording.exchange.findIndex(
      (e, i) => i >= cursor && e.from === "client" && e.message?.method === m.method,
    );
    if (at === -1) return [`the recording never saw a client send ${m.method}`];
    const recordedId = recording.exchange[at]?.message?.id;
    const nextClient = recording.exchange.findIndex((e, i) => i > at && e.from === "client");
    cursor = nextClient === -1 ? recording.exchange.length : nextClient;
    return recording.exchange.slice(at + 1, cursor).map((entry) => {
      const message = { ...entry.message };
      const answersThisRequest = message.method === undefined && message.id === recordedId;
      if (answersThisRequest && "id" in m) message.id = m.id;
      return message;
    });
  });
}

/** Answers the handshake the way the echo recording did, then hands `turn/start` to `turn`. */
export function hostWith(turn: (id: number) => HostReply[]): {
  transport: MuseTransport;
  sent: MuseOutboundMessage[];
} {
  return scripted((m) => {
    if (!("method" in m) || !("id" in m)) return [];
    const id = Number(m.id);
    if (m.method === "turn/start") return turn(id);
    if (m.method === "session/start") {
      return [{ jsonrpc: "2.0", id, result: { session: { sessionId: SESSION_ID } } }];
    }
    if (m.method === "approval/decide") return [];
    return [{ jsonrpc: "2.0", id, result: {} }];
  });
}

export function turnAck(id: number): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id,
    result: {
      commandId: TURN_ID,
      disposition: "started",
      startedNewTurn: true,
      status: "accepted",
      turnId: TURN_ID,
    },
  };
}

export function turnCompleted(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    method: "turn/completed",
    params: { sessionId: SESSION_ID, turnId: TURN_ID, terminal: "completed", ...extra },
  };
}
