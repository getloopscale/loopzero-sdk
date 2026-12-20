/**
 * G8 T1.3 — W3C SSE encoder.
 */
import { describe, expect, it } from "vitest";
import { encodeSseChunk } from "../../src/subscription/internal/sse-encoder.js";
import { parseSseW3C } from "../../src/subscription/internal/sse-parser.js";

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe("encodeSseChunk", () => {
  it("encodes event + data + id with double-newline terminator", () => {
    const out = decode(encodeSseChunk({ event: "message", data: "hello", id: "ev-1" }));
    expect(out).toBe("event: message\nid: ev-1\ndata: hello\n\n");
  });

  it("encodes data-only event with default behavior", () => {
    const out = decode(encodeSseChunk({ data: "ping" }));
    expect(out).toBe("data: ping\n\n");
  });

  it("encodes multi-line data as multiple data: lines", () => {
    const out = decode(encodeSseChunk({ data: "line1\nline2\nline3" }));
    expect(out).toBe("data: line1\ndata: line2\ndata: line3\n\n");
  });

  it("encodes retry hint as integer ms", () => {
    const out = decode(encodeSseChunk({ retry: 5000 }));
    expect(out).toBe("retry: 5000\n\n");
  });

  it("encodes comment as : prefix", () => {
    const out = decode(encodeSseChunk({ comment: "keepalive" }));
    expect(out).toBe(": keepalive\n\n");
  });

  it("emits blank-line-only terminator for empty event", () => {
    const out = decode(encodeSseChunk({}));
    expect(out).toBe("\n\n");
  });

  it("throws on newline in event name", () => {
    expect(() => encodeSseChunk({ event: "bad\nname" })).toThrow(TypeError);
  });

  it("throws on newline in id", () => {
    expect(() => encodeSseChunk({ id: "bad\nid" })).toThrow(TypeError);
  });

  it("throws on non-integer retry", () => {
    expect(() => encodeSseChunk({ retry: 1.5 })).toThrow(TypeError);
    expect(() => encodeSseChunk({ retry: -1 })).toThrow(TypeError);
  });
});

// loopzero-sdk#186: the parser ends a line at CR as well as LF, so the encoder must treat CR the
// same way. An id with a CR reached the client cut at it, and the reconnect resumed from the wrong
// cursor.
describe("a carriage return in an SSE field", () => {
  const roundTrip = async (chunk: Parameters<typeof encodeSseChunk>[0]) => {
    async function* source() {
      yield encodeSseChunk(chunk);
    }
    const events = [];
    for await (const event of parseSseW3C(source())) events.push(event);
    return events;
  };

  it("test_an_id_with_a_carriage_return_is_refused", () => {
    expect(() => encodeSseChunk({ id: "7\rX" })).toThrow(TypeError);
  });

  it("test_an_event_name_with_a_carriage_return_is_refused", () => {
    expect(() => encodeSseChunk({ event: "bad\rname" })).toThrow(TypeError);
  });

  it("test_data_with_a_carriage_return_keeps_both_lines", async () => {
    const [event] = await roundTrip({ data: "first\rsecond" });

    expect(event?.data).toBe("first\nsecond");
  });

  it("test_a_comment_with_a_carriage_return_adds_no_field", async () => {
    const events = await roundTrip({ comment: "keepalive\rid: forged", data: "x" });

    expect(events.map((event) => event.id)).toEqual([undefined]);
  });
});
