/**
 * The whisper-cli transcriber against a real whisper.cpp build and model, with no fake between.
 *
 * Skipped unless `LOOPZERO_LIVE_WHISPER_CLI=1`, the `LOOPZERO_LIVE_*` convention of
 * `voice-backends-live.test.ts`. It needs `LOOPZERO_LIVE_WHISPER_MODEL` (the path of a ggml model
 * file such as `ggml-base.bin`), and reads `LOOPZERO_LIVE_WHISPER_CLI_PATH` (default: `whisper-cli`
 * on the PATH) and `ffmpeg` on the PATH. Nothing leaves the machine.
 *
 * The speech is made locally: ffmpeg's `flite` source speaks a known sentence into a WAV, which is
 * transcribed as is, and then re-encoded to Ogg/Opus, the encoding of a Telegram or WhatsApp voice
 * note, which takes the ffmpeg conversion path. Each transcript must hold the sentence's words.
 *
 * Run once on 2026-12-02 with whisper.cpp v1.9.5 built from source (tarball SHA-256
 * ff1a9053feb509ff9d7729703355541ae9690073a6b1c40eb692c962e0dc1720) and `ggml-base.bin`
 * (SHA-256 60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe): both passed.
 */

import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createWhisperCliTranscriber } from "../src/voice.js";

const live = process.env.LOOPZERO_LIVE_WHISPER_CLI === "1";
const modelPath = process.env.LOOPZERO_LIVE_WHISPER_MODEL ?? "";
const binaryPath = process.env.LOOPZERO_LIVE_WHISPER_CLI_PATH ?? "whisper-cli";
const TIMEOUT = 180_000;

const SENTENCE = "The quick brown fox jumps over the lazy dog near the old stone bridge.";
const EXPECTED_WORDS = ["quick", "brown", "fox", "jumps", "lazy", "dog", "stone", "bridge"];

let dir = "";
let wav: Uint8Array = new Uint8Array();
let opus: Uint8Array = new Uint8Array();

/**
 * The expected words missing from `text`, compared with spaces and punctuation removed: a first
 * run wrote "stone bridge" as "stonebridge", which is the right speech in another spelling.
 */
function missingWords(text: string): string[] {
  const letters = text.toLowerCase().replace(/[^a-z]/g, "");
  return EXPECTED_WORDS.filter((word) => !letters.includes(word));
}

describe.skipIf(!live)("whisper-cli transcriber, live", () => {
  beforeAll(async () => {
    if (modelPath === "")
      throw new Error("LOOPZERO_LIVE_WHISPER_MODEL must name a ggml model file");
    dir = await mkdtemp(join(tmpdir(), "whisper-cli-live-"));
    const wavPath = join(dir, "sentence.wav");
    const opusPath = join(dir, "sentence.ogg");
    execFileSync("ffmpeg", [
      "-nostdin",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      `flite=text='${SENTENCE}':voice=slt`,
      wavPath,
    ]);
    execFileSync("ffmpeg", [
      "-nostdin",
      "-loglevel",
      "error",
      "-y",
      "-i",
      wavPath,
      "-c:a",
      "libopus",
      "-b:a",
      "24k",
      opusPath,
    ]);
    wav = new Uint8Array(await readFile(wavPath));
    opus = new Uint8Array(await readFile(opusPath));
  }, TIMEOUT);

  afterAll(async () => {
    if (dir !== "") await rm(dir, { recursive: true, force: true });
  });

  it(
    "transcribes a spoken WAV sentence",
    async () => {
      const transcribe = createWhisperCliTranscriber({ modelPath, binaryPath, language: "en" });

      const { text } = await transcribe({ data: wav, mediaType: "audio/wav" });

      expect(missingWords(text)).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "transcribes the same sentence as an Ogg/Opus voice note, through ffmpeg",
    async () => {
      const transcribe = createWhisperCliTranscriber({ modelPath, binaryPath });

      const { text } = await transcribe({ data: opus, mediaType: "audio/ogg; codecs=opus" });

      expect(missingWords(text)).toEqual([]);
    },
    TIMEOUT,
  );
});
