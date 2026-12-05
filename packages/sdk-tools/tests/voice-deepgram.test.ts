/**
 * The Deepgram pre-recorded transcriber against a typed fake `fetch`: nothing here reaches
 * Deepgram. Every answer body is copied from a published source, named beside it:
 *
 * - `SPACEWALK_ANSWER`: the 200 example of https://developers.deepgram.com/docs/pre-recorded-audio
 *   (read 2026-12-03), with its `words` and `paragraphs` cut to the first entries.
 * - Error bodies: https://developers.deepgram.com/docs/errors (read 2026-12-03).
 * - `detected_language` on a channel: https://developers.deepgram.com/docs/language-detection
 *   (read 2026-12-03).
 * - The multichannel join and the malformed shapes: OpenClaw's
 *   `extensions/deepgram/audio.test.ts` (`makeChannels`, "retains provider order", "rejects wrong
 *   nested shape"), at commit 963ef4ea9.
 */

import { describe, expect, it } from "vitest";

import type { VoiceFetch } from "../src/internal/audio-api.js";
import {
  createDeepgramTranscriber,
  DEEPGRAM_BASE_URL,
  type DeepgramTranscriberOptions,
  VoiceProviderFailure,
} from "../src/voice.js";

const KEY = "dg-test-secret-key-0123456789";
const WAV = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]);

interface Call {
  url: string;
  init: RequestInit;
}

function fakeFetch(answer: () => Response): { fetchImpl: VoiceFetch; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return answer();
    },
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function failureOf(promise: Promise<unknown>): Promise<VoiceProviderFailure> {
  const err = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(VoiceProviderFailure);
  return err as VoiceProviderFailure;
}

// Deepgram docs, pre-recorded-audio, "Analyze the response".
const SPACEWALK_ANSWER = {
  metadata: {
    transaction_key: "deprecated",
    request_id: "2479c8c8-8185-40ac-9ac6-f0874419f793",
    sha256: "154e291ecfa8be6ab8343560bcc109008fa7853eb5372533e8efdefc9b504c33",
    created: "2024-02-06T19:56:16.180Z",
    duration: 25.933313,
    channels: 1,
    models: ["30089e05-99d1-4376-b32e-c263170674af"],
    model_info: {
      "30089e05-99d1-4376-b32e-c263170674af": {
        name: "2-general-nova",
        version: "2024-01-09.29447",
        arch: "nova-3",
      },
    },
  },
  results: {
    channels: [
      {
        alternatives: [
          {
            transcript:
              "Yeah. As as much as, it's worth celebrating, the first, spacewalk, with an all female team, I think many of us are looking forward to it just being normal.",
            confidence: 0.99902344,
            words: [
              {
                word: "yeah",
                start: 0.08,
                end: 0.32,
                confidence: 0.9975586,
                punctuated_word: "Yeah.",
              },
            ],
          },
        ],
      },
    ],
  },
};

function channels(transcripts: unknown[]) {
  return {
    results: {
      channels: transcripts.map((transcript) => ({
        alternatives: [{ transcript }, { transcript: "Unused hypothesis." }],
      })),
    },
  };
}

function build(fetchImpl: VoiceFetch, extra: Partial<DeepgramTranscriberOptions> = {}) {
  return createDeepgramTranscriber({ apiKey: KEY, env: {}, fetchImpl, ...extra });
}

describe("createDeepgramTranscriber", () => {
  it("posts the raw clip to <baseUrl>/listen with a Token header and returns the transcript", async () => {
    const { fetchImpl, calls } = fakeFetch(() => json(SPACEWALK_ANSWER));

    const result = await build(fetchImpl)({ data: WAV, mediaType: "audio/wav" });

    expect(result).toEqual({
      text: SPACEWALK_ANSWER.results.channels[0]?.alternatives[0]?.transcript,
      requestId: "2479c8c8-8185-40ac-9ac6-f0874419f793",
      durationSeconds: 25.933313,
      confidence: 0.99902344,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${DEEPGRAM_BASE_URL}/listen?model=nova-3&smart_format=true`);
    expect(calls[0]?.init.method).toBe("POST");
    expect(calls[0]?.init.redirect).toBe("manual");
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Token ${KEY}`);
    expect(headers["content-type"]).toBe("audio/wav");
    expect(calls[0]?.init.body).toEqual(WAV);
  });

  it("sends model, language, keyterms as repeated parameters and extra query options", async () => {
    const { fetchImpl, calls } = fakeFetch(() => json(SPACEWALK_ANSWER));

    await build(fetchImpl, {
      baseUrl: "https://dg.example.com/v1/",
      model: "nova-2",
      language: "pt-BR",
      smartFormat: false,
      keyterms: ["LoopZero", "Deepgram"],
      query: { diarize: true, punctuate: true, tag: ["a", "b"] },
    })({ data: WAV, mediaType: "audio/x-wav" });

    const url = new URL(calls[0]?.url ?? "");
    expect(`${url.origin}${url.pathname}`).toBe("https://dg.example.com/v1/listen");
    expect(url.searchParams.get("model")).toBe("nova-2");
    expect(url.searchParams.get("language")).toBe("pt-BR");
    expect(url.searchParams.get("smart_format")).toBe("false");
    expect(url.searchParams.getAll("keyterm")).toEqual(["LoopZero", "Deepgram"]);
    expect(url.searchParams.get("diarize")).toBe("true");
    expect(url.searchParams.get("punctuate")).toBe("true");
    expect(url.searchParams.getAll("tag")).toEqual(["a", "b"]);
  });

  it("reads the key from DEEPGRAM_API_KEY when no apiKey is passed", async () => {
    const { fetchImpl, calls } = fakeFetch(() => json(SPACEWALK_ANSWER));

    await createDeepgramTranscriber({ env: { DEEPGRAM_API_KEY: " env-key " }, fetchImpl })({
      data: WAV,
      mediaType: "audio/wav",
    });

    expect((calls[0]?.init.headers as Record<string, string>).authorization).toBe("Token env-key");
  });

  it("prefers the apiKey option over DEEPGRAM_API_KEY", async () => {
    const { fetchImpl, calls } = fakeFetch(() => json(SPACEWALK_ANSWER));

    await createDeepgramTranscriber({
      apiKey: "option-key",
      env: { DEEPGRAM_API_KEY: "env-key" },
      fetchImpl,
    })({ data: WAV, mediaType: "audio/wav" });

    expect((calls[0]?.init.headers as Record<string, string>).authorization).toBe(
      "Token option-key",
    );
  });

  it("throws at build time when neither apiKey nor DEEPGRAM_API_KEY is set", () => {
    expect(() => createDeepgramTranscriber({ env: { DEEPGRAM_API_KEY: "  " } })).toThrow(
      "createDeepgramTranscriber: apiKey or DEEPGRAM_API_KEY must be a non-empty string",
    );
  });

  it("joins the first alternative of each channel in provider order and skips silent ones", async () => {
    const { fetchImpl } = fakeFetch(() =>
      json(channels([" Left track. ", "", " Right track. ", "Right track."])),
    );

    const result = await build(fetchImpl)({ data: WAV, mediaType: "audio/wav" });

    expect(result.text).toBe("Left track.\n\nRight track.\n\nRight track.");
  });

  it("reports every channel silent as empty_transcript", async () => {
    const { fetchImpl } = fakeFetch(() => json(channels(["", "   "])));

    const failure = await failureOf(build(fetchImpl)({ data: WAV, mediaType: "audio/wav" }));

    expect(failure.code).toBe("empty_transcript");
  });

  it.each([
    ["no results", { metadata: {} }],
    ["channels not a list", { results: { channels: { alternatives: [] } } }],
    ["a channel without alternatives", { results: { channels: [{}] } }],
    ["a non-string transcript", channels(["First track.", 123])],
    ["a missing transcript", channels(["hello", undefined])],
  ])("refuses an answer with %s as invalid_response", async (_name, body) => {
    const { fetchImpl } = fakeFetch(() => json(body));

    const failure = await failureOf(build(fetchImpl)({ data: WAV, mediaType: "audio/wav" }));

    expect(failure.code).toBe("invalid_response");
  });

  it("names the detected language when Deepgram returns one", async () => {
    const answer = structuredClone(channels(["Bom dia."])) as {
      results: { channels: Array<Record<string, unknown>> };
    };
    const first = answer.results.channels[0];
    if (first) first.detected_language = "pt";
    const { fetchImpl } = fakeFetch(() => json(answer));

    const result = await build(fetchImpl, { query: { detect_language: true } })({
      data: WAV,
      mediaType: "audio/wav",
    });

    expect(result.detectedLanguage).toBe("pt");
  });

  it("maps Deepgram's documented 401 body to unauthorized with its err_code and err_msg", async () => {
    const { fetchImpl } = fakeFetch(() =>
      json({ err_code: "INVALID_AUTH", err_msg: "Invalid credentials.", request_id: "uuid" }, 401),
    );

    const failure = await failureOf(build(fetchImpl)({ data: WAV, mediaType: "audio/wav" }));

    expect(failure.code).toBe("unauthorized");
    expect(failure.detail).toEqual({
      status: 401,
      provider_code: "INVALID_AUTH",
      provider_message: "Invalid credentials.",
    });
  });

  it("maps the documented 402 to payment_required and the INVALID_JSON category form", async () => {
    const payment = await failureOf(
      build(
        fakeFetch(() =>
          json(
            {
              err_code: "ASR_PAYMENT_REQUIRED",
              err_msg:
                "Project does not have enough credits for an ASR request and does not have an overage agreement.",
              request_id: "uuid",
            },
            402,
          ),
        ).fetchImpl,
      )({ data: WAV, mediaType: "audio/wav" }),
    );
    const invalid = await failureOf(
      build(
        fakeFetch(() =>
          json(
            {
              category: "INVALID_JSON",
              message: "Invalid JSON submitted.",
              details: "Json deserialize error: expected `:` at line 3 column 13",
              request_id: "uuid",
            },
            400,
          ),
        ).fetchImpl,
      )({ data: WAV, mediaType: "audio/wav" }),
    );

    expect(payment.code).toBe("payment_required");
    expect(payment.detail.provider_code).toBe("ASR_PAYMENT_REQUIRED");
    expect(invalid.code).toBe("invalid_request");
    expect(invalid.detail).toMatchObject({
      provider_code: "INVALID_JSON",
      provider_message: "Invalid JSON submitted.",
    });
  });

  it("redacts the key when the error body echoes it", async () => {
    const { fetchImpl } = fakeFetch(() =>
      json({ err_code: "INVALID_AUTH", err_msg: `Invalid credentials: Token ${KEY}` }, 401),
    );

    const failure = await failureOf(build(fetchImpl)({ data: WAV, mediaType: "audio/wav" }));

    expect(failure.detail.provider_message).toBe("Invalid credentials: Token [REDACTED]");
    expect(failure.message).not.toContain(KEY);
  });

  it("redacts a key echoed past the 300-character cut, so no prefix of it survives", async () => {
    const padding = "x".repeat(290);
    const { fetchImpl } = fakeFetch(() => new Response(`${padding} ${KEY}`, { status: 500 }));

    const failure = await failureOf(build(fetchImpl)({ data: WAV, mediaType: "audio/wav" }));

    expect(failure.code).toBe("upstream_error");
    expect(String(failure.detail.provider_message)).not.toContain(KEY.slice(0, 8));
  });

  it("makes one request on a 429 and leaves the retry to the caller", async () => {
    const { fetchImpl, calls } = fakeFetch(() =>
      json(
        {
          err_code: "TOO_MANY_REQUESTS",
          err_msg: "Too many requests. Please try again later",
          request_id: "uuid",
        },
        429,
      ),
    );

    const failure = await failureOf(build(fetchImpl)({ data: WAV, mediaType: "audio/wav" }));

    expect(failure.code).toBe("rate_limited");
    expect(calls).toHaveLength(1);
  });

  it("refuses an unknown media type and an empty clip before any request", async () => {
    const { fetchImpl, calls } = fakeFetch(() => json(SPACEWALK_ANSWER));
    const transcribe = build(fetchImpl);

    const unknown = await failureOf(transcribe({ data: WAV, mediaType: "video/x-msvideo" }));
    const empty = await failureOf(transcribe({ data: new Uint8Array(), mediaType: "audio/wav" }));

    expect(unknown.code).toBe("unsupported_audio_type");
    expect(empty.code).toBe("empty_audio");
    expect(calls).toHaveLength(0);
  });

  it("reports the caller's abort as aborted", async () => {
    const fetchImpl: VoiceFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    const controller = new AbortController();

    const pending = build(fetchImpl)(
      { data: WAV, mediaType: "audio/wav" },
      { signal: controller.signal },
    );
    controller.abort();

    expect((await failureOf(pending)).code).toBe("aborted");
  });

  it("throws at build time on a base URL that is not http(s) and an empty model", () => {
    expect(() => createDeepgramTranscriber({ apiKey: KEY, baseUrl: "ftp://dg/v1" })).toThrow(
      "baseUrl must be http or https",
    );
    expect(() => createDeepgramTranscriber({ apiKey: KEY, model: " " })).toThrow(
      "model must be a non-empty string",
    );
  });
});
