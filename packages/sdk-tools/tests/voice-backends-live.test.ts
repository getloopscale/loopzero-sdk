/**
 * The voice backends against OpenRouter, with no fake in between.
 *
 * Skipped unless `LOOPZERO_LIVE_TTS=1` (speech) or `LOOPZERO_LIVE_TRANSCRIBE=1` (transcription),
 * the `LOOPZERO_LIVE_*` convention of `hub-tools-live.test.ts`. Both need `OPENROUTER_API_KEY`,
 * which is read here and never printed. Each call is billed by OpenRouter at a fraction of a cent.
 *
 * The speech suite writes the clip it produced to `LOOPZERO_LIVE_VOICE_OUT_DIR` (default: a fresh
 * temporary directory) so a person can listen to it. The transcription suite synthesizes a known
 * sentence first, or reads the clip at `LOOPZERO_LIVE_TRANSCRIBE_AUDIO` (an `.mp3`), then checks
 * that the words come back. With `ffmpeg` on the PATH it also re-encodes the clip to Ogg/Opus,
 * the encoding of a Telegram voice note, and transcribes that.
 *
 * Models (overridable): speech `hexgrad/kokoro-82m` with voice `af_alloy`
 * (`LOOPZERO_LIVE_TTS_MODEL`, `LOOPZERO_LIVE_TTS_VOICE`); chat transcription
 * `google/gemini-2.5-flash-lite` (`LOOPZERO_LIVE_TRANSCRIBE_CHAT_MODEL`); endpoint transcription
 * `openai/whisper-1` (`LOOPZERO_LIVE_TRANSCRIBE_MODEL`).
 */

import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import {
  type AudioClip,
  createChatAudioTranscriber,
  createOpenAiCompatibleSpeechSynthesizer,
  createOpenAiCompatibleTranscriber,
  OPENROUTER_BASE_URL,
} from "../src/voice-entry.js";

const liveTts = process.env.LOOPZERO_LIVE_TTS === "1";
const liveTranscribe = process.env.LOOPZERO_LIVE_TRANSCRIBE === "1";
const apiKey = (process.env.OPENROUTER_API_KEY ?? "").trim();
const TIMEOUT = 120_000;

// No compound a transcriber may write as one word (a first run read "river bank" as "riverbank").
const SENTENCE = "The quick brown fox jumps over the lazy dog near the old stone bridge.";
const EXPECTED_WORDS = ["quick", "brown", "fox", "jumps", "lazy", "dog", "old", "stone", "bridge"];

const ttsModel = process.env.LOOPZERO_LIVE_TTS_MODEL ?? "hexgrad/kokoro-82m";
const ttsVoice = process.env.LOOPZERO_LIVE_TTS_VOICE ?? "af_alloy";

function synthesizer() {
  return createOpenAiCompatibleSpeechSynthesizer({
    apiKey,
    baseUrl: OPENROUTER_BASE_URL,
    model: ttsModel,
    voice: ttsVoice,
    responseFormat: "mp3",
    timeoutMs: TIMEOUT,
  });
}

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z\s]/g, " ")
    .split(/\s+/)
    .filter((word) => word !== "");
}

function hasFfmpeg(): boolean {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(!liveTts)("live: speech through OpenRouter /audio/speech", () => {
  it("synthesizes_a_known_sentence_into_a_playable_mp3", { timeout: TIMEOUT }, async () => {
    expect(apiKey, "OPENROUTER_API_KEY is not set").not.toBe("");

    const { audio, mimeType } = await synthesizer()(SENTENCE);

    expect(mimeType).toBe("audio/mpeg");
    // An MP3 starts with an ID3 tag or an MPEG frame sync (11 set bits).
    const id3 = audio[0] === 0x49 && audio[1] === 0x44 && audio[2] === 0x33;
    const frameSync = audio[0] === 0xff && ((audio[1] ?? 0) & 0xe0) === 0xe0;
    expect(id3 || frameSync).toBe(true);
    expect(audio.length).toBeGreaterThan(5_000);
    const outDir =
      process.env.LOOPZERO_LIVE_VOICE_OUT_DIR ?? (await mkdtemp(join(tmpdir(), "voice-live-")));
    await mkdir(outDir, { recursive: true });
    await writeFile(join(outDir, "known-sentence.mp3"), audio);
  });
});

describe.skipIf(!liveTranscribe)("live: transcription through OpenRouter", () => {
  let mp3: AudioClip;

  beforeAll(async () => {
    expect(apiKey, "OPENROUTER_API_KEY is not set").not.toBe("");
    const recorded = process.env.LOOPZERO_LIVE_TRANSCRIBE_AUDIO;
    mp3 =
      recorded === undefined
        ? { data: (await synthesizer()(SENTENCE)).audio, mediaType: "audio/mpeg" }
        : { data: new Uint8Array(await readFile(recorded)), mediaType: "audio/mpeg" };
  }, TIMEOUT);

  it("a_chat_model_with_audio_input_transcribes_the_known_sentence", {
    timeout: TIMEOUT,
  }, async () => {
    const transcribe = createChatAudioTranscriber({
      apiKey,
      baseUrl: OPENROUTER_BASE_URL,
      model: process.env.LOOPZERO_LIVE_TRANSCRIBE_CHAT_MODEL ?? "google/gemini-2.5-flash-lite",
      language: "en",
      timeoutMs: TIMEOUT,
    });

    const { text } = await transcribe(mp3);

    expect(words(text)).toEqual(expect.arrayContaining(EXPECTED_WORDS));
  });

  it.skipIf(!hasFfmpeg())(
    "a_chat_model_transcribes_the_sentence_as_an_ogg_opus_voice_note",
    { timeout: TIMEOUT },
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "voice-live-ogg-"));
      await writeFile(join(dir, "in.mp3"), mp3.data);
      execFileSync("ffmpeg", [
        "-loglevel",
        "error",
        "-i",
        join(dir, "in.mp3"),
        "-c:a",
        "libopus",
        "-b:a",
        "32k",
        join(dir, "voice.ogg"),
      ]);
      const voiceNote: AudioClip = {
        data: new Uint8Array(await readFile(join(dir, "voice.ogg"))),
        mediaType: "audio/ogg",
      };
      const transcribe = createChatAudioTranscriber({
        apiKey,
        baseUrl: OPENROUTER_BASE_URL,
        model: process.env.LOOPZERO_LIVE_TRANSCRIBE_CHAT_MODEL ?? "google/gemini-2.5-flash-lite",
        timeoutMs: TIMEOUT,
      });

      const { text } = await transcribe(voiceNote);

      expect(words(text)).toEqual(expect.arrayContaining(EXPECTED_WORDS));
    },
  );

  it("the_openai_compatible_transcriptions_endpoint_transcribes_the_known_sentence", {
    timeout: TIMEOUT,
  }, async () => {
    const transcribe = createOpenAiCompatibleTranscriber({
      apiKey,
      baseUrl: OPENROUTER_BASE_URL,
      model: process.env.LOOPZERO_LIVE_TRANSCRIBE_MODEL ?? "openai/whisper-1",
      language: "en",
      timeoutMs: TIMEOUT,
    });

    const { text } = await transcribe(mp3);

    expect(words(text)).toEqual(expect.arrayContaining(EXPECTED_WORDS));
  });
});
