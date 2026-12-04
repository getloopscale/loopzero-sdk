/**
 * The Deepgram realtime transcriber against a WebSocket server started in each test on
 * 127.0.0.1 (`websocket-test-server.ts`): Node's own WebSocket client, a real handshake and real
 * frames, nothing reaching Deepgram. The server speaks the message shapes Deepgram documents:
 *
 * - `TELL_ME_MORE`: the `Results` example of https://developers.deepgram.com/docs/live-streaming-audio
 *   (read 2026-12-03), words cut to the first two.
 * - `UtteranceEnd`, `SpeechStarted`, `Metadata` (after `CloseStream`), `Finalize` with
 *   `from_finalize`, `KeepAlive` as a text frame, and the close codes `1008 DATA-0000` and
 *   `1011 NET-0000`: the pages utterance-end, speech-started, close-stream, finalize,
 *   audio-keep-alive and stt-troubleshooting-websocket-data-and-net-errors under
 *   https://developers.deepgram.com/docs/ (read 2026-12-03).
 * - The turn sequences ("repeats", "ends a stalled turn without speech_final", "does not
 *   duplicate an ended turn") and the reconnect cases: OpenClaw's
 *   `extensions/deepgram/realtime-transcription-provider.test.ts` at commit 963ef4ea9.
 */

import { afterEach, describe, expect, it } from "vitest";

import {
  createDeepgramRealtimeTranscriber,
  type DeepgramRealtimeTranscriberOptions,
  type RealtimeTranscriptionEvent,
  type RealtimeTranscriptionSession,
  transcribeAudioStream,
  VoiceProviderFailure,
} from "../src/voice.js";
import { startWebSocketServer, type TestServer, type TestSocket } from "./websocket-test-server.js";

const KEY = "dg-realtime-secret-key-0123456789";

// Deepgram docs, live-streaming-audio, "Analyze the response".
const TELL_ME_MORE = {
  type: "Results",
  channel_index: [0, 1],
  duration: 1.98,
  start: 5.99,
  is_final: true,
  speech_final: true,
  channel: {
    alternatives: [
      {
        transcript: "Tell me more about this.",
        confidence: 0.99964225,
        words: [
          {
            word: "tell",
            start: 6.0699997,
            end: 6.3499994,
            confidence: 0.99782443,
            punctuated_word: "Tell",
          },
          {
            word: "me",
            start: 6.3499994,
            end: 6.6299996,
            confidence: 0.9998324,
            punctuated_word: "me",
          },
        ],
      },
    ],
  },
  metadata: {
    request_id: "52cc0efe-fa77-4aa7-b79c-0dda09de2f14",
    model_info: { name: "2-general-nova", version: "2024-01-18.26916", arch: "nova-2" },
    model_uuid: "c0d1a568-ce81-4fea-97e7-bd45cb1fdf3c",
  },
  from_finalize: false,
};

// Deepgram docs, close-stream: what the server sends after `CloseStream`.
const CLOSE_METADATA = {
  type: "Metadata",
  transaction_key: "deprecated",
  request_id: "8c8ebea9-dbec-45fa-a035-e4632cb05b5f",
  sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  created: "2024-08-29T22:37:55.202Z",
  duration: 0.0,
  channels: 0,
};

/** A `Results` frame in the shape OpenClaw's tests send: text, is_final, speech_final, from_finalize. */
function result(text: string, isFinal = false, speechFinal = false, fromFinalize = false) {
  return {
    type: "Results",
    channel_index: [0, 1],
    start: 0,
    duration: 1,
    is_final: isFinal,
    speech_final: speechFinal,
    from_finalize: fromFinalize,
    channel: { alternatives: [{ transcript: text, confidence: 0.9, words: [] }] },
  };
}

const servers: TestServer[] = [];
// Each session is aborted after its test: a close would wait for a CloseStream answer most of
// these servers never send.
const teardown: AbortController[] = [];

afterEach(async () => {
  for (const controller of teardown.splice(0)) controller.abort();
  await Promise.all(servers.splice(0).map((server) => server.stop()));
});

function teardownSignal(signal?: AbortSignal): AbortSignal {
  const controller = new AbortController();
  teardown.push(controller);
  return signal === undefined ? controller.signal : AbortSignal.any([signal, controller.signal]);
}

async function serve(
  onConnection?: (socket: TestSocket) => void,
  options?: Parameters<typeof startWebSocketServer>[1],
): Promise<TestServer> {
  const server = await startWebSocketServer(onConnection, options);
  servers.push(server);
  return server;
}

async function open(
  server: TestServer,
  extra: Partial<DeepgramRealtimeTranscriberOptions> = {},
  signal?: AbortSignal,
): Promise<RealtimeTranscriptionSession> {
  return createDeepgramRealtimeTranscriber({
    apiKey: KEY,
    env: {},
    baseUrl: server.baseUrl,
    ...extra,
  })({ signal: teardownSignal(signal) });
}

/** Read events until one matches `stop` (inclusive), failing the test after `timeoutMs`. */
async function readUntil(
  iterator: AsyncIterator<RealtimeTranscriptionEvent>,
  stop: (event: RealtimeTranscriptionEvent) => boolean,
  timeoutMs = 3000,
): Promise<RealtimeTranscriptionEvent[]> {
  const events: RealtimeTranscriptionEvent[] = [];
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const remaining = deadline - Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(`no matching event within ${timeoutMs} ms`)),
        remaining,
      );
    });
    const next = await Promise.race([iterator.next(), timeout]).finally(() => clearTimeout(timer));
    if (next.done) throw new Error("the stream ended before a matching event");
    events.push(next.value);
    if (stop(next.value)) return events;
  }
}

/** Read to the end of the stream. */
async function drain(iterator: AsyncIterator<RealtimeTranscriptionEvent>) {
  const events: RealtimeTranscriptionEvent[] = [];
  for (let next = await iterator.next(); !next.done; next = await iterator.next()) {
    events.push(next.value);
  }
  return events;
}

async function failureOf(promise: Promise<unknown>): Promise<VoiceProviderFailure> {
  const err = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(VoiceProviderFailure);
  return err as VoiceProviderFailure;
}

/** Wait for a condition on server-side state, polling it, never for a guessed duration. */
async function waitFor(condition: () => boolean, what: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`never happened: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function textFrames(socket: TestSocket | undefined): unknown[] {
  return (socket?.frames ?? [])
    .filter((frame) => frame.kind === "text")
    .map((frame) => JSON.parse(frame.kind === "text" ? frame.text : "") as unknown);
}

/** Answer `CloseStream` the way Deepgram documents: final results, then Metadata, then 1000. */
function answerCloseStream(socket: TestSocket, finals: unknown[] = []): void {
  socket.onFrame((frame) => {
    if (
      frame.kind !== "text" ||
      (JSON.parse(frame.text) as { type?: string }).type !== "CloseStream"
    ) {
      return;
    }
    for (const message of finals) socket.sendJson(message);
    socket.sendJson(CLOSE_METADATA);
    socket.close(1000);
  });
}

describe("createDeepgramRealtimeTranscriber: connecting", () => {
  it("opens <baseUrl>/listen over ws with a Token header and the stream parameters", async () => {
    const server = await serve();

    await open(server, {
      model: "nova-3",
      language: "en-US",
      encoding: "linear16",
      sampleRate: 16_000,
      keyterms: ["LoopZero"],
      endpointingMs: 300,
      query: { diarize: true },
    });

    const request = server.requests[0];
    expect(request?.url.pathname).toBe("/v1/listen");
    expect(request?.headers.authorization).toBe(`Token ${KEY}`);
    expect(Object.fromEntries(request?.url.searchParams ?? [])).toEqual({
      model: "nova-3",
      language: "en-US",
      smart_format: "true",
      keyterm: "LoopZero",
      encoding: "linear16",
      sample_rate: "16000",
      channels: "1",
      interim_results: "true",
      utterance_end_ms: "1000",
      vad_events: "true",
      endpointing: "300",
      diarize: "true",
    });
  });

  it("sends no encoding or sample rate when none is given, so Deepgram reads the container", async () => {
    const server = await serve();

    await open(server);

    const params = server.requests[0]?.url.searchParams;
    expect(params?.has("encoding")).toBe(false);
    expect(params?.has("sample_rate")).toBe(false);
  });

  it("rejects a refused handshake as connect_failed without the key in the message", async () => {
    const server = await serve(undefined, { rejectWithStatus: 401 });

    const failure = await failureOf(open(server));

    expect(failure.code).toBe("connect_failed");
    expect(failure.message).not.toContain(KEY);
  });

  it("rejects a handshake that never completes as timeout in the connect phase", async () => {
    const server = await serve(undefined, { neverAnswer: true });

    const failure = await failureOf(open(server, { connectTimeoutMs: 100 }));

    expect(failure.code).toBe("timeout");
    expect(failure.detail).toEqual({ phase: "connect", timeout_ms: 100 });
  });

  it("rejects an already aborted signal as aborted before connecting", async () => {
    const server = await serve();

    const failure = await failureOf(open(server, {}, AbortSignal.abort()));

    expect(failure.code).toBe("aborted");
    expect(server.requests).toHaveLength(0);
  });

  it("throws at build time on a missing key, an encoding without a sample rate, or a bad URL", () => {
    expect(() => createDeepgramRealtimeTranscriber({ env: {} })).toThrow(
      "apiKey or DEEPGRAM_API_KEY must be a non-empty string",
    );
    expect(() =>
      createDeepgramRealtimeTranscriber({ apiKey: KEY, env: {}, encoding: "linear16" }),
    ).toThrow("sampleRate is required when encoding is set");
    expect(() =>
      createDeepgramRealtimeTranscriber({ apiKey: KEY, env: {}, baseUrl: "ftp://dg/secret" }),
    ).toThrow("baseUrl must be http, https, ws or wss");
  });

  it("reads the key from DEEPGRAM_API_KEY when no apiKey is passed", async () => {
    const server = await serve();

    await createDeepgramRealtimeTranscriber({
      env: { DEEPGRAM_API_KEY: "env-key" },
      baseUrl: server.baseUrl,
    })({ signal: teardownSignal() });

    expect(server.requests[0]?.headers.authorization).toBe("Token env-key");
  });
});

describe("createDeepgramRealtimeTranscriber: transcripts", () => {
  it("yields the documented Results message as a final transcript with its words", async () => {
    const server = await serve((socket) => socket.sendJson(TELL_ME_MORE));
    const iterator = (await open(server))[Symbol.asyncIterator]();

    const events = await readUntil(iterator, (event) => event.type === "transcript");

    expect(events.at(-1)).toEqual({
      type: "transcript",
      text: "Tell me more about this.",
      isFinal: true,
      speechFinal: true,
      fromFinalize: false,
      startSeconds: 5.99,
      durationSeconds: 1.98,
      confidence: 0.99964225,
      words: [
        {
          word: "tell",
          punctuatedWord: "Tell",
          startSeconds: 6.0699997,
          endSeconds: 6.3499994,
          confidence: 0.99782443,
        },
        {
          word: "me",
          punctuatedWord: "me",
          startSeconds: 6.3499994,
          endSeconds: 6.6299996,
          confidence: 0.9998324,
        },
      ],
    });
  });

  it("marks an interim result as not final and a later final as final", async () => {
    const server = await serve((socket) => {
      socket.sendJson(result("yeah so"));
      socket.sendJson(result("yeah so my card", true));
    });
    const iterator = (await open(server))[Symbol.asyncIterator]();

    const events = await readUntil(
      iterator,
      (event) => event.type === "transcript" && event.isFinal,
    );

    const transcripts = events.filter((event) => event.type === "transcript");
    expect(transcripts.map((event) => [event.text, event.isFinal])).toEqual([
      ["yeah so", false],
      ["yeah so my card", true],
    ]);
  });

  it.each([
    [
      "joins the finals of a turn at speech_final",
      [result("good", true), result("bye", true, true)],
      ["good bye"],
    ],
    ["repeats", [result("yes", true, true), result("yes", true, true)], ["yes", "yes"]],
    [
      "drops an interim tail at speech_final",
      [result("a", true), result("b"), result("", true, true)],
      ["a"],
    ],
  ])("turns: %s", async (_name, frames, turns) => {
    const server = await serve((socket) => {
      for (const frame of frames) socket.sendJson(frame);
      socket.sendJson({ type: "Error", variant: "SchemaError", description: "frames delivered" });
    });
    const iterator = (await open(server))[Symbol.asyncIterator]();

    const events = await readUntil(iterator, (event) => event.type === "provider_error");

    expect(events.filter((event) => event.type === "turn").map((event) => event.text)).toEqual(
      turns,
    );
  });

  it("ends a stalled turn on UtteranceEnd and does not repeat it at a later empty speech_final", async () => {
    const server = await serve((socket) => {
      socket.sendJson(result("Testing. 123.", true));
      socket.sendJson({ channel: [0, 1], last_word_end: 2.395, type: "UtteranceEnd" });
      socket.sendJson(result("", true, true));
      socket.sendJson({ type: "Error", variant: "SchemaError", description: "frames delivered" });
    });
    const iterator = (await open(server))[Symbol.asyncIterator]();

    const events = await readUntil(iterator, (event) => event.type === "provider_error");

    expect(events.filter((event) => event.type === "turn").map((event) => event.text)).toEqual([
      "Testing. 123.",
    ]);
    expect(events).toContainEqual({ type: "utterance_end", lastWordEndSeconds: 2.395 });
  });

  it("yields SpeechStarted with its timestamp", async () => {
    const server = await serve((socket) =>
      socket.sendJson({ type: "SpeechStarted", channel: [0, 1], timestamp: 9.54 }),
    );
    const iterator = (await open(server))[Symbol.asyncIterator]();

    const events = await readUntil(iterator, (event) => event.type === "speech_started");

    expect(events.at(-1)).toEqual({ type: "speech_started", timestampSeconds: 9.54 });
  });

  it("keeps the stream open after a SchemaError and yields it as provider_error", async () => {
    const server = await serve((socket) => {
      socket.sendJson({ type: "Error", variant: "SchemaError", description: "unknown field" });
      socket.sendJson(TELL_ME_MORE);
    });
    const iterator = (await open(server))[Symbol.asyncIterator]();

    const events = await readUntil(iterator, (event) => event.type === "transcript");

    expect(events[0]).toEqual({
      type: "provider_error",
      variant: "SchemaError",
      description: "unknown field",
    });
  });

  it("fails the stream with invalid_response on a frame that is not JSON", async () => {
    const server = await serve((socket) => socket.sendText("not json"));
    const iterator = (await open(server))[Symbol.asyncIterator]();

    const failure = await failureOf(drain(iterator));

    expect(failure.code).toBe("invalid_response");
  });

  it("fails with too_large instead of holding a turn over 256 KiB", async () => {
    const server = await serve((socket) => {
      socket.sendJson(result("x".repeat(256 * 1024), true));
      socket.sendJson(result("y", true));
    });
    const iterator = (await open(server))[Symbol.asyncIterator]();

    const failure = await failureOf(drain(iterator));

    expect(failure.code).toBe("too_large");
    expect(failure.detail.reason).toBe("turn_text");
  });
});

describe("createDeepgramRealtimeTranscriber: sending", () => {
  it("sends each chunk as one binary frame, in order, and skips an empty chunk", async () => {
    const server = await serve();
    const session = await open(server);

    session.sendAudio(new Uint8Array([1, 2]));
    session.sendAudio(new Uint8Array());
    session.sendAudio(new Uint8Array([3]));

    const socket = server.sockets[0];
    await waitFor(() => (socket?.frames.length ?? 0) >= 2, "two audio frames");
    expect(socket?.frames).toEqual([
      { kind: "binary", bytes: new Uint8Array([1, 2]) },
      { kind: "binary", bytes: new Uint8Array([3]) },
    ]);
  });

  it("sends KeepAlive as a text frame while no audio flows", async () => {
    const server = await serve();
    await open(server, { keepAliveIntervalMs: 30 });

    const socket = server.sockets[0];
    await waitFor(() => textFrames(socket).length >= 2, "two KeepAlive frames");

    expect(textFrames(socket).slice(0, 2)).toEqual([{ type: "KeepAlive" }, { type: "KeepAlive" }]);
  });

  it("sends no KeepAlive in an interval that carried audio", async () => {
    const server = await serve();
    const session = await open(server, { keepAliveIntervalMs: 200 });
    const socket = server.sockets[0];

    // Audio every 20 ms for 600 ms: three keepalive intervals, each of which carried audio.
    for (let i = 0; i < 30; i += 1) {
      session.sendAudio(new Uint8Array([i]));
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await waitFor(() => (socket?.frames.length ?? 0) >= 30, "thirty audio frames");

    expect(textFrames(socket)).toEqual([]);
  });

  it("sends Finalize and yields the from_finalize result as a turn", async () => {
    const server = await serve((socket) =>
      socket.onFrame((frame) => {
        if (frame.kind === "text" && frame.text.includes("Finalize")) {
          socket.sendJson(result("flushed words", true, false, true));
        }
      }),
    );
    const session = await open(server);
    const iterator = session[Symbol.asyncIterator]();

    session.finalize();
    const events = await readUntil(iterator, (event) => event.type === "turn");

    expect(textFrames(server.sockets[0])).toEqual([{ type: "Finalize" }]);
    expect(events.at(-1)).toEqual({ type: "turn", text: "flushed words" });
  });

  it("fails with send_buffer_full when a chunk would push the send buffer over its ceiling", async () => {
    const server = await serve();
    const session = await open(server, { maxBufferedBytes: 1024 });
    const iterator = session[Symbol.asyncIterator]();

    session.sendAudio(new Uint8Array(4096));
    const failure = await failureOf(drain(iterator));

    expect(failure.code).toBe("send_buffer_full");
    expect(failure.detail).toMatchObject({ max_buffered_bytes: 1024 });
  });
});

describe("createDeepgramRealtimeTranscriber: closing", () => {
  it("sends CloseStream, yields the final results and Metadata, then ends", async () => {
    const server = await serve((socket) => answerCloseStream(socket, [TELL_ME_MORE]));
    const session = await open(server);
    const iterator = session[Symbol.asyncIterator]();

    const closed = session.close();
    const events = await drain(iterator);
    await closed;

    expect(textFrames(server.sockets[0])).toEqual([{ type: "CloseStream" }]);
    expect(events.map((event) => event.type)).toEqual(["transcript", "turn", "metadata"]);
    expect(events.at(-1)).toEqual({
      type: "metadata",
      requestId: "8c8ebea9-dbec-45fa-a035-e4632cb05b5f",
      durationSeconds: 0,
    });
  });

  it("closes the socket itself and fails with timeout when Deepgram never closes after CloseStream", async () => {
    const server = await serve();
    const session = await open(server, { closeTimeoutMs: 100 });
    const iterator = session[Symbol.asyncIterator]();

    await session.close();
    const failure = await failureOf(drain(iterator));

    expect(failure.code).toBe("timeout");
    expect(failure.detail).toEqual({ phase: "close", timeout_ms: 100 });
    expect(await server.sockets[0]?.clientClosed).toBe(1000);
  });

  it("refuses audio after close as invalid_request", async () => {
    const server = await serve((socket) => answerCloseStream(socket));
    const session = await open(server);

    await session.close();

    expect(() => session.sendAudio(new Uint8Array([1]))).toThrow(VoiceProviderFailure);
    expect(() => session.sendAudio(new Uint8Array([1]))).toThrow("session_closed");
  });

  it("closes the socket and fails with aborted when the caller aborts", async () => {
    const server = await serve();
    const controller = new AbortController();
    const session = await open(server, {}, controller.signal);
    const iterator = session[Symbol.asyncIterator]();

    controller.abort();
    const failure = await failureOf(drain(iterator));

    expect(failure.code).toBe("aborted");
    expect(await server.sockets[0]?.clientClosed).toBe(1000);
  });

  it("fails with connection_closed and does not reconnect on 1008 DATA-0000", async () => {
    const server = await serve((socket) => socket.close(1008, "DATA-0000"));
    const iterator = (await open(server, { reconnectDelayMs: 10 }))[Symbol.asyncIterator]();

    const failure = await failureOf(drain(iterator));

    expect(failure.code).toBe("connection_closed");
    expect(failure.detail).toMatchObject({ close_code: 1008, close_reason: "DATA-0000" });
    expect(server.requests).toHaveLength(1);
  });

  it("redacts the key from a close reason that echoes it", async () => {
    const server = await serve((socket) => socket.close(1008, `bad token ${KEY}`));
    const iterator = (await open(server))[Symbol.asyncIterator]();

    const failure = await failureOf(drain(iterator));

    expect(failure.detail.close_reason).toBe("bad token [REDACTED]");
  });
});

describe("createDeepgramRealtimeTranscriber: reconnecting", () => {
  it("reconnects after 1011 NET-0000, ends the confirmed turn, and keeps transcribing", async () => {
    let connections = 0;
    const server = await serve((socket) => {
      connections += 1;
      if (connections === 1) {
        socket.sendJson(result("old", true));
        socket.sendJson(result("tail"));
        setTimeout(() => socket.close(1011, "NET-0000"), 20);
        return;
      }
      socket.sendJson(result("new", true, true));
    });
    const iterator = (await open(server, { reconnectDelayMs: 10 }))[Symbol.asyncIterator]();

    const events = await readUntil(
      iterator,
      (event) => event.type === "turn" && event.text === "new",
    );

    expect(events.filter((event) => event.type !== "transcript")).toEqual([
      { type: "disconnected", closeCode: 1011, closeReason: "NET-0000", attempt: 1 },
      { type: "turn", text: "old" },
      { type: "reconnected", attempt: 1 },
      { type: "turn", text: "new" },
    ]);
    expect(server.requests).toHaveLength(2);
  });

  it("queues audio sent while reconnecting and drops the oldest past maxQueuedAudioBytes", async () => {
    let connections = 0;
    const server = await serve((socket) => {
      connections += 1;
      if (connections === 1) socket.destroy();
    });
    const session = await open(server, { reconnectDelayMs: 100, maxQueuedAudioBytes: 4 });
    const iterator = session[Symbol.asyncIterator]();
    await readUntil(iterator, (event) => event.type === "disconnected");

    session.sendAudio(new Uint8Array([1, 1]));
    session.sendAudio(new Uint8Array([2, 2]));
    session.sendAudio(new Uint8Array([3, 3]));
    const events = await readUntil(iterator, (event) => event.type === "reconnected");

    expect(events).toContainEqual({ type: "audio_dropped", bytes: 2 });
    await waitFor(
      () => (server.sockets[1]?.frames.length ?? 0) >= 2,
      "queued audio on the new socket",
    );
    expect(server.sockets[1]?.frames).toEqual([
      { kind: "binary", bytes: new Uint8Array([2, 2]) },
      { kind: "binary", bytes: new Uint8Array([3, 3]) },
    ]);
  });

  it("gives up after maxReconnectAttempts with connection_closed", async () => {
    let connections = 0;
    const server = await serve((socket) => {
      connections += 1;
      socket.close(1011, "NET-0000");
    });
    const iterator = (await open(server, { reconnectDelayMs: 10, maxReconnectAttempts: 2 }))[
      Symbol.asyncIterator
    ]();

    const failure = await failureOf(drain(iterator));

    expect(failure.code).toBe("connection_closed");
    expect(failure.detail).toMatchObject({ close_code: 1011, reconnect_attempts: 2 });
    expect(connections).toBe(3);
  });

  it("does not reconnect when maxReconnectAttempts is 0", async () => {
    const server = await serve((socket) => socket.close(1011, "NET-0000"));
    const iterator = (await open(server, { maxReconnectAttempts: 0 }))[Symbol.asyncIterator]();

    const failure = await failureOf(drain(iterator));

    expect(failure.code).toBe("connection_closed");
    expect(server.requests).toHaveLength(1);
  });
});

describe("transcribeAudioStream", () => {
  it("sends every chunk of the audio, closes the stream, and yields events to the end", async () => {
    const server = await serve((socket) => answerCloseStream(socket, [TELL_ME_MORE]));
    const transcriber = createDeepgramRealtimeTranscriber({
      apiKey: KEY,
      env: {},
      baseUrl: server.baseUrl,
    });
    async function* audio() {
      yield new Uint8Array([1]);
      yield new Uint8Array([2]);
    }

    const events: RealtimeTranscriptionEvent[] = [];
    for await (const event of transcribeAudioStream(transcriber, audio())) events.push(event);

    expect(server.sockets[0]?.frames.slice(0, 2)).toEqual([
      { kind: "binary", bytes: new Uint8Array([1]) },
      { kind: "binary", bytes: new Uint8Array([2]) },
    ]);
    expect(events.map((event) => event.type)).toEqual(["transcript", "turn", "metadata"]);
  });

  it("closes the session when the consumer stops early", async () => {
    const server = await serve((socket) => socket.sendJson(TELL_ME_MORE));
    const transcriber = createDeepgramRealtimeTranscriber({
      apiKey: KEY,
      env: {},
      baseUrl: server.baseUrl,
    });
    async function* silence() {
      await new Promise((resolve) => setTimeout(resolve, 10_000));
      yield new Uint8Array([0]);
    }

    for await (const event of transcribeAudioStream(transcriber, silence())) {
      if (event.type === "transcript") break;
    }

    expect(await server.sockets[0]?.clientClosed).toBe(1000);
  });

  it("rethrows the audio source's error after closing the session", async () => {
    const server = await serve();
    const transcriber = createDeepgramRealtimeTranscriber({
      apiKey: KEY,
      env: {},
      baseUrl: server.baseUrl,
    });
    async function* broken(): AsyncGenerator<Uint8Array> {
      yield new Uint8Array([1]);
      throw new Error("microphone unplugged");
    }

    const consume = async () => {
      for await (const _event of transcribeAudioStream(transcriber, broken())) {
        // reads to the end
      }
    };

    await expect(consume()).rejects.toThrow("microphone unplugged");
    expect(await server.sockets[0]?.clientClosed).toBe(1000);
  });
});
