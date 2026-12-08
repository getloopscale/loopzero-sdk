/**
 * A WebSocket server on 127.0.0.1 for tests, written against RFC 6455 with `node:http` alone so the
 * package gains no dependency. It accepts the upgrade, unmasks client frames, answers pings, echoes
 * a close, and lets a test send text frames and close with a chosen code and reason. Fragmented
 * client frames are refused: Node's WebSocket client never fragments a message.
 */

import { createHash } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

const ACCEPT_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/** What the client sent: a text frame (decoded) or a binary frame. */
export type ClientFrame = { kind: "text"; text: string } | { kind: "binary"; bytes: Uint8Array };

/** One accepted connection, seen from the server. */
export interface TestSocket {
  /** Every data frame received so far, in order. */
  readonly frames: ClientFrame[];
  sendText(text: string): void;
  sendJson(value: unknown): void;
  /** Send a close frame with `code` and `reason`, then end the TCP stream. */
  close(code: number, reason?: string): void;
  /** Drop the TCP connection without a close frame (the client sees 1006). */
  destroy(): void;
  /** Called on each data frame as it arrives. */
  onFrame(listener: (frame: ClientFrame) => void): void;
  /** Resolves when the client sends a close frame, with its code. */
  readonly clientClosed: Promise<number | undefined>;
}

/** The upgrade request as the server saw it. */
export interface UpgradeRequest {
  readonly url: URL;
  readonly headers: IncomingHttpHeaders;
}

export interface TestServer {
  /** `http://127.0.0.1:<port><path>`. */
  readonly baseUrl: string;
  readonly requests: UpgradeRequest[];
  readonly sockets: TestSocket[];
  stop(): Promise<void>;
}

export interface TestServerOptions {
  /** Path the base URL carries, such as `/v1`. */
  path?: string;
  /** Refuse the upgrade with this HTTP status instead of accepting it. */
  rejectWithStatus?: number;
  /** Accept the TCP connection and never answer the upgrade. */
  neverAnswer?: boolean;
}

function frame(opcode: number, payload: Uint8Array): Buffer {
  const length = payload.byteLength;
  let header: Buffer;
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, length]);
  } else if (length < 65_536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
}

interface ParsedFrame {
  readonly opcode: number;
  readonly payload: Buffer;
  readonly consumed: number;
}

function payloadOffset(buffer: Buffer): { length: number; offset: number } | undefined {
  const short = (buffer[1] ?? 0) & 0x7f;
  if (short < 126) return { length: short, offset: 2 };
  if (short === 126) {
    return buffer.length < 4 ? undefined : { length: buffer.readUInt16BE(2), offset: 4 };
  }
  return buffer.length < 10 ? undefined : { length: Number(buffer.readBigUInt64BE(2)), offset: 10 };
}

function parseFrame(buffer: Buffer): ParsedFrame | undefined {
  if (buffer.length < 2) return undefined;
  const head = buffer[0] ?? 0;
  if ((head & 0x80) === 0) throw new Error("test server: fragmented client frames are unsupported");
  const size = payloadOffset(buffer);
  if (size === undefined) return undefined;
  const maskAt = size.offset;
  const dataAt = maskAt + 4;
  if (buffer.length < dataAt + size.length) return undefined;
  const mask = buffer.subarray(maskAt, dataAt);
  const payload = Buffer.from(buffer.subarray(dataAt, dataAt + size.length));
  for (let i = 0; i < payload.length; i += 1) payload[i] = (payload[i] ?? 0) ^ (mask[i % 4] ?? 0);
  return { opcode: head & 0x0f, payload, consumed: dataAt + size.length };
}

function acceptSocket(socket: Duplex): TestSocket {
  const frames: ClientFrame[] = [];
  const listeners: Array<(frame: ClientFrame) => void> = [];
  let pending = Buffer.alloc(0);
  let resolveClosed: (code: number | undefined) => void = () => undefined;
  const clientClosed = new Promise<number | undefined>((resolve) => {
    resolveClosed = resolve;
  });
  const write = (opcode: number, payload: Uint8Array) => {
    if (!socket.destroyed && socket.writable) socket.write(frame(opcode, payload));
  };
  const onClientClose = (payload: Buffer) => {
    resolveClosed(payload.length >= 2 ? payload.readUInt16BE(0) : undefined);
    write(0x8, payload.subarray(0, 2));
    socket.end();
  };
  const onData = (received: ClientFrame) => {
    frames.push(received);
    for (const listener of listeners) listener(received);
  };
  const handle = (parsed: ParsedFrame) => {
    if (parsed.opcode === 0x8) onClientClose(parsed.payload);
    else if (parsed.opcode === 0x9) write(0xa, parsed.payload);
    else if (parsed.opcode === 0x1) onData({ kind: "text", text: parsed.payload.toString("utf8") });
    else if (parsed.opcode === 0x2)
      onData({ kind: "binary", bytes: new Uint8Array(parsed.payload) });
  };
  socket.on("data", (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);
    for (let parsed = parseFrame(pending); parsed; parsed = parseFrame(pending)) {
      pending = pending.subarray(parsed.consumed);
      handle(parsed);
    }
  });
  socket.on("close", () => resolveClosed(undefined));
  socket.on("error", () => undefined);
  return {
    frames,
    clientClosed,
    sendText: (text) => write(0x1, Buffer.from(text, "utf8")),
    sendJson: (value) => write(0x1, Buffer.from(JSON.stringify(value), "utf8")),
    close: (code, reason = "") => {
      const payload = Buffer.alloc(2 + Buffer.byteLength(reason));
      payload.writeUInt16BE(code, 0);
      payload.write(reason, 2, "utf8");
      write(0x8, payload);
      socket.end();
    },
    destroy: () => socket.destroy(),
    onFrame: (listener) => listeners.push(listener),
  };
}

function answerUpgrade(
  request: IncomingMessage,
  socket: Duplex,
  options: TestServerOptions,
): boolean {
  if (options.neverAnswer) return false;
  if (options.rejectWithStatus !== undefined) {
    const body = JSON.stringify({ err_code: "INVALID_AUTH", err_msg: "Invalid credentials." });
    socket.end(
      `HTTP/1.1 ${options.rejectWithStatus} Rejected\r\ncontent-type: application/json\r\n` +
        `content-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`,
    );
    return false;
  }
  const key = String(request.headers["sec-websocket-key"] ?? "");
  const accept = createHash("sha1").update(`${key}${ACCEPT_GUID}`).digest("base64");
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\n" +
      `sec-websocket-accept: ${accept}\r\n\r\n`,
  );
  return true;
}

/** Start a server; `onConnection` runs for each accepted socket. Call `stop()` after the test. */
export async function startWebSocketServer(
  onConnection: (socket: TestSocket) => void = () => undefined,
  options: TestServerOptions = {},
): Promise<TestServer> {
  const requests: UpgradeRequest[] = [];
  const sockets: TestSocket[] = [];
  const raw = new Set<Duplex>();
  const server = createServer((_req, res) => res.writeHead(426).end());
  server.on("upgrade", (request: IncomingMessage, socket: Duplex) => {
    raw.add(socket);
    socket.on("close", () => raw.delete(socket));
    requests.push({
      url: new URL(request.url ?? "/", "http://127.0.0.1"),
      headers: request.headers,
    });
    if (!answerUpgrade(request, socket, options)) return;
    const accepted = acceptSocket(socket);
    sockets.push(accepted);
    onConnection(accepted);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}${options.path ?? "/v1"}`,
    requests,
    sockets,
    stop: async () => {
      for (const socket of raw) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
