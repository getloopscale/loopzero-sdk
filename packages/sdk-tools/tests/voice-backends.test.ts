/**
 * The speech and transcription backends of `loopzero-sdk-tools/voice`, against a typed fake
 * `fetch`: nothing here reaches a provider. The request shapes are the ones OpenAI and OpenRouter
 * document (see the module headers); the live suite in `voice-backends-live.test.ts` proves them
 * against OpenRouter.
 */

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { VoiceFetch } from "../src/internal/audio-api.js";
import { createTextToSpeechTool } from "../src/text-to-speech.js";
import {
  type ChatAudioTranscriptionRequestBody,
  createChatAudioTranscriber,
  createOpenAiCompatibleSpeechSynthesizer,
  createOpenAiCompatibleTranscriber,
  OPENROUTER_BASE_URL,
  type SpeechRequestBody,
  VoiceProviderFailure,
} from "../src/voice-entry.js";
import { textHandler } from "./text-handler.js";

const KEY = "sk-test-secret-key";
const MP3 = new Uint8Array([0xff, 0xf3, 0x44, 0xc4, 1, 2, 3]);

interface Call {
  url: string;
  init: RequestInit;
}

function fakeFetch(answer: (call: Call) => Response | Promise<Response>): {
  fetchImpl: VoiceFetch;
  calls: Call[];
} {
  const calls: Call[] = [];
  const fetchImpl: VoiceFetch = async (url, init) => {
    const call = { url, init };
    calls.push(call);
    return answer(call);
  };
  return { fetchImpl, calls };
}

async function failureOf(promise: Promise<unknown>): Promise<VoiceProviderFailure> {
  const err = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(VoiceProviderFailure);
  return err as VoiceProviderFailure;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("createOpenAiCompatibleSpeechSynthesizer", () => {
  function build(fetchImpl: VoiceFetch, extra: Record<string, unknown> = {}) {
    return createOpenAiCompatibleSpeechSynthesizer({
      apiKey: KEY,
      baseUrl: `${OPENROUTER_BASE_URL}/`,
      model: "hexgrad/kokoro-82m",
      voice: "af_alloy",
      fetchImpl,
      ...extra,
    });
  }

  it("posts the OpenAI speech body to <baseUrl>/audio/speech and returns the clip with its type", async () => {
    const { fetchImpl, calls } = fakeFetch(
      () => new Response(MP3, { status: 200, headers: { "content-type": "audio/mpeg" } }),
    );

    const result = await build(fetchImpl, { speed: 1.25 })("Hello there.");

    expect(result).toEqual({ audio: MP3, mimeType: "audio/mpeg" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://openrouter.ai/api/v1/audio/speech");
    expect(calls[0]?.init.method).toBe("POST");
    expect(calls[0]?.init.redirect).toBe("manual");
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Bearer ${KEY}`);
    const body = JSON.parse(String(calls[0]?.init.body)) as SpeechRequestBody;
    expect(body).toEqual({
      model: "hexgrad/kokoro-82m",
      input: "Hello there.",
      voice: "af_alloy",
      response_format: "mp3",
      speed: 1.25,
    });
  });

  it("labels the clip by the asked format when the provider sends no audio content type", async () => {
    const { fetchImpl } = fakeFetch(
      () =>
        new Response(MP3, {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        }),
    );

    const result = await build(fetchImpl, { responseFormat: "wav" })("Hi.");

    expect(result.mimeType).toBe("audio/wav");
  });

  it("turns a 401 into unauthorized with the provider's message and never the key", async () => {
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse({ error: { message: "No auth credentials found", code: 401 } }, 401),
    );

    const failure = await failureOf(build(fetchImpl)("Hi."));

    expect(failure.operation).toBe("speech");
    expect(failure.code).toBe("unauthorized");
    expect(failure.detail).toEqual({ status: 401, provider_message: "No auth credentials found" });
    expect(failure.message).not.toContain(KEY);
  });

  it("maps 402 to payment_required and 429 to rate_limited", async () => {
    const payment = await failureOf(
      build(fakeFetch(() => jsonResponse({ error: { message: "credits" } }, 402)).fetchImpl)("a"),
    );
    const limited = await failureOf(
      build(fakeFetch(() => new Response("slow down", { status: 429 })).fetchImpl)("a"),
    );

    expect(payment.code).toBe("payment_required");
    expect(limited.code).toBe("rate_limited");
    expect(limited.detail.provider_message).toBe("slow down");
  });

  it("refuses a redirect instead of following it with the key", async () => {
    const { fetchImpl } = fakeFetch(
      () => new Response(null, { status: 307, headers: { location: "https://elsewhere.test/" } }),
    );

    const failure = await failureOf(build(fetchImpl)("Hi."));

    expect(failure.code).toBe("redirect_blocked");
    expect(failure.detail.status).toBe(307);
  });

  it("refuses a 200 whose body is JSON rather than audio", async () => {
    const { fetchImpl } = fakeFetch(() => jsonResponse({ url: "https://x.test/a.mp3" }));

    const failure = await failureOf(build(fetchImpl)("Hi."));

    expect(failure.code).toBe("invalid_response");
    expect(failure.detail.reason).toBe("body_is_not_audio");
  });

  it("refuses an empty clip and one larger than maxAudioBytes", async () => {
    const empty = await failureOf(
      build(fakeFetch(() => new Response(new Uint8Array(0), { status: 200 })).fetchImpl)("Hi."),
    );
    const large = await failureOf(
      build(fakeFetch(() => new Response(new Uint8Array(11), { status: 200 })).fetchImpl, {
        maxAudioBytes: 10,
      })("Hi."),
    );

    expect(empty.code).toBe("empty_audio");
    expect(large.code).toBe("too_large");
    expect(large.detail.max_bytes).toBe(10);
  });

  it("reports the deadline as timeout, the caller's abort as aborted, a network error as fetch_failed", async () => {
    const hang: VoiceFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    const timeout = await failureOf(build(hang, { timeoutMs: 20 })("Hi."));
    const controller = new AbortController();
    const pending = build(hang)("Hi.", { signal: controller.signal });
    controller.abort();
    const aborted = await failureOf(pending);
    const network = await failureOf(
      build(async () => {
        throw new TypeError("fetch failed");
      })("Hi."),
    );

    expect(timeout.code).toBe("timeout");
    expect(timeout.detail.timeout_ms).toBe(20);
    expect(aborted.code).toBe("aborted");
    expect(network.code).toBe("fetch_failed");
  });

  it("refuses empty text before any request", async () => {
    const { fetchImpl, calls } = fakeFetch(() => new Response(MP3));

    const failure = await failureOf(build(fetchImpl)("   "));

    expect(failure.code).toBe("invalid_request");
    expect(calls).toHaveLength(0);
  });

  it("throws at build time on a missing key, a bad base URL or a missing voice", () => {
    const base = { apiKey: KEY, baseUrl: OPENROUTER_BASE_URL, model: "m", voice: "v" };
    expect(() => createOpenAiCompatibleSpeechSynthesizer({ ...base, apiKey: " " })).toThrow(
      /apiKey must be a non-empty string/,
    );
    expect(() => createOpenAiCompatibleSpeechSynthesizer({ ...base, baseUrl: "ftp://x" })).toThrow(
      /baseUrl must be http or https/,
    );
    expect(() => createOpenAiCompatibleSpeechSynthesizer({ ...base, voice: "" })).toThrow(
      /voice must be a non-empty string/,
    );
  });

  describe("as the provider of the text_to_speech tool", () => {
    let root: string | undefined;
    afterEach(async () => {
      if (root !== undefined) await rm(root, { recursive: true, force: true });
    });

    it("writes the synthesized clip into the project as an mp3", async () => {
      root = await mkdtemp(join(tmpdir(), "voice-tts-"));
      const { fetchImpl } = fakeFetch(
        () => new Response(MP3, { status: 200, headers: { "content-type": "audio/mpeg" } }),
      );
      const tool = createTextToSpeechTool({ synthesize: build(fetchImpl), projectRoot: root });

      const result = JSON.parse(await textHandler(tool)({ text: "Hello.", filename: "hello" }));

      expect(result).toEqual({
        ok: true,
        path: "audio/hello.mp3",
        mime_type: "audio/mpeg",
        bytes: 7,
      });
      expect(new Uint8Array(await readFile(join(root, "audio/hello.mp3")))).toEqual(MP3);
    });

    it("reports a provider failure as synthesis_failed with the typed code in the message", async () => {
      root = await mkdtemp(join(tmpdir(), "voice-tts-"));
      const { fetchImpl } = fakeFetch(() => jsonResponse({ error: { message: "bad voice" } }, 400));
      const tool = createTextToSpeechTool({ synthesize: build(fetchImpl), projectRoot: root });

      const result = JSON.parse(await textHandler(tool)({ text: "Hello." }));

      expect(result.ok).toBe(false);
      expect(result.error).toBe("synthesis_failed");
      expect(result.message).toContain("invalid_request");
      expect(result.message).toContain("bad voice");
    });
  });
});

describe("createOpenAiCompatibleTranscriber", () => {
  const OGG = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 9, 9]);

  function build(fetchImpl: VoiceFetch, extra: Record<string, unknown> = {}) {
    return createOpenAiCompatibleTranscriber({
      apiKey: KEY,
      baseUrl: "https://api.openai.com/v1",
      model: "whisper-1",
      fetchImpl,
      ...extra,
    });
  }

  it("uploads the clip as multipart with model, language and prompt, and returns the trimmed text", async () => {
    const { fetchImpl, calls } = fakeFetch(() => jsonResponse({ text: "  hello world \n" }));

    const result = await build(fetchImpl, { language: "en", prompt: "LoopZero" })({
      data: OGG,
      mediaType: "audio/ogg; codecs=opus",
    });

    expect(result).toEqual({ text: "hello world" });
    expect(calls[0]?.url).toBe("https://api.openai.com/v1/audio/transcriptions");
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers["content-type"]).toBeUndefined();
    const form = calls[0]?.init.body as FormData;
    const file = form.get("file") as File;
    expect(file.name).toBe("audio.ogg");
    expect(file.type).toBe("audio/ogg");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(OGG);
    expect(form.get("model")).toBe("whisper-1");
    expect(form.get("language")).toBe("en");
    expect(form.get("prompt")).toBe("LoopZero");
    expect(form.get("response_format")).toBe("json");
  });

  it("keeps the clip's own file name", async () => {
    const { fetchImpl, calls } = fakeFetch(() => jsonResponse({ text: "hi" }));

    await build(fetchImpl)({ data: OGG, mediaType: "audio/mpeg", filename: "song.mp3" });

    expect(((calls[0]?.init.body as FormData).get("file") as File).name).toBe("song.mp3");
  });

  it("refuses an unknown media type, an empty clip and an oversized one before any request", async () => {
    const { fetchImpl, calls } = fakeFetch(() => jsonResponse({ text: "x" }));
    const transcribe = build(fetchImpl, { maxAudioBytes: 4 });

    const unknown = await failureOf(transcribe({ data: OGG.slice(0, 2), mediaType: "video/mp4" }));
    const empty = await failureOf(transcribe({ data: new Uint8Array(0), mediaType: "audio/ogg" }));
    const large = await failureOf(transcribe({ data: OGG, mediaType: "audio/ogg" }));

    expect(unknown.code).toBe("unsupported_audio_type");
    expect(unknown.detail.media_type).toBe("video/mp4");
    expect(empty.code).toBe("empty_audio");
    expect(large.code).toBe("too_large");
    expect(calls).toHaveLength(0);
  });

  it("refuses an answer without text and one with only whitespace", async () => {
    const noText = await failureOf(
      build(fakeFetch(() => jsonResponse({ transcript: "x" })).fetchImpl)({
        data: OGG,
        mediaType: "audio/ogg",
      }),
    );
    const blank = await failureOf(
      build(fakeFetch(() => jsonResponse({ text: "  " })).fetchImpl)({
        data: OGG,
        mediaType: "audio/ogg",
      }),
    );
    const notJson = await failureOf(
      build(fakeFetch(() => new Response("<html>", { status: 200 })).fetchImpl)({
        data: OGG,
        mediaType: "audio/ogg",
      }),
    );

    expect(noText.code).toBe("invalid_response");
    expect(blank.code).toBe("empty_transcript");
    expect(notJson.code).toBe("invalid_response");
    expect(notJson.operation).toBe("transcription");
  });
});

describe("createChatAudioTranscriber", () => {
  const MP3_CLIP = { data: MP3, mediaType: "audio/mpeg" };

  function build(fetchImpl: VoiceFetch, extra: Record<string, unknown> = {}) {
    return createChatAudioTranscriber({
      apiKey: KEY,
      baseUrl: OPENROUTER_BASE_URL,
      model: "google/gemini-2.5-flash-lite",
      fetchImpl,
      ...extra,
    });
  }

  it("sends the audio as a base64 input_audio part with its format and returns the answer", async () => {
    const { fetchImpl, calls } = fakeFetch(() =>
      jsonResponse({ choices: [{ message: { role: "assistant", content: " The cat sat. " } }] }),
    );

    const result = await build(fetchImpl, { language: "en" })(MP3_CLIP);

    expect(result).toEqual({ text: "The cat sat." });
    expect(calls[0]?.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    const body = JSON.parse(String(calls[0]?.init.body)) as ChatAudioTranscriptionRequestBody;
    expect(body.model).toBe("google/gemini-2.5-flash-lite");
    expect(body.temperature).toBe(0);
    const [instruction, audio] = body.messages[0].content;
    expect(instruction.text).toContain("Transcribe");
    expect(instruction.text).toContain('"en"');
    expect(audio).toEqual({
      type: "input_audio",
      input_audio: { data: Buffer.from(MP3).toString("base64"), format: "mp3" },
    });
  });

  it("names a Telegram voice note's Ogg/Opus as format ogg", async () => {
    const { fetchImpl, calls } = fakeFetch(() =>
      jsonResponse({ choices: [{ message: { content: "hi" } }] }),
    );

    await build(fetchImpl)({ data: MP3, mediaType: "audio/ogg" });

    const body = JSON.parse(String(calls[0]?.init.body)) as ChatAudioTranscriptionRequestBody;
    expect(body.messages[0].content[1].input_audio.format).toBe("ogg");
  });

  it("joins a content list of text parts", async () => {
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse({
        choices: [
          {
            message: {
              content: [
                { type: "text", text: "one " },
                { type: "text", text: "two" },
              ],
            },
          },
        ],
      }),
    );

    expect(await build(fetchImpl)(MP3_CLIP)).toEqual({ text: "one two" });
  });

  it("turns a 200 that carries an error object into upstream_error with the provider's message", async () => {
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse({ error: { message: "Provider returned error", code: 502 } }),
    );

    const failure = await failureOf(build(fetchImpl)(MP3_CLIP));

    expect(failure.code).toBe("upstream_error");
    expect(failure.detail.provider_message).toBe("Provider returned error");
  });

  it("reports a null answer as empty_transcript and a missing one as invalid_response", async () => {
    const empty = await failureOf(
      build(fakeFetch(() => jsonResponse({ choices: [{ message: { content: null } }] })).fetchImpl)(
        MP3_CLIP,
      ),
    );
    const missing = await failureOf(
      build(fakeFetch(() => jsonResponse({ choices: [] })).fetchImpl)(MP3_CLIP),
    );

    expect(empty.code).toBe("empty_transcript");
    expect(missing.code).toBe("invalid_response");
  });

  it("maps a 400 from the model to invalid_request", async () => {
    const fetchImpl = vi.fn<VoiceFetch>(async () =>
      jsonResponse({ error: { message: "audio format not supported" } }, 400),
    );

    const failure = await failureOf(build(fetchImpl)(MP3_CLIP));

    expect(failure.code).toBe("invalid_request");
    expect(failure.detail.provider_message).toBe("audio format not supported");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
