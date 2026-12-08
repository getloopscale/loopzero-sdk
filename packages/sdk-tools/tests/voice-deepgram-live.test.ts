/**
 * The Deepgram transcribers against Deepgram itself, with no fake in between.
 *
 * Skipped unless `DEEPGRAM_API_KEY` is set; the key is read here and never printed. The audio is
 * the sample Deepgram's own documentation transcribes, `https://dpgr.am/spacewalk.wav` (25.9 s,
 * an astronaut speaking of the first all-female spacewalk), downloaded once per run
 * (`LOOPZERO_LIVE_DEEPGRAM_AUDIO` names a local WAV to use instead). Each run is billed by
 * Deepgram at its per-minute rate for about 26 s of audio, twice.
 */

import { readFile } from "node:fs/promises";

import { beforeAll, describe, expect, it } from "vitest";

import {
  createDeepgramRealtimeTranscriber,
  createDeepgramTranscriber,
  type RealtimeTranscriptionEvent,
  transcribeAudioStream,
  VoiceProviderFailure,
} from "../src/voice.js";

const apiKey = (process.env.DEEPGRAM_API_KEY ?? "").trim();
const TIMEOUT = 120_000;
const SAMPLE_URL = "https://dpgr.am/spacewalk.wav";

let audio: Uint8Array = new Uint8Array();

async function loadAudio(): Promise<Uint8Array> {
  const local = process.env.LOOPZERO_LIVE_DEEPGRAM_AUDIO;
  if (local !== undefined && local !== "") return new Uint8Array(await readFile(local));
  const response = await fetch(SAMPLE_URL);
  if (!response.ok) throw new Error(`downloading ${SAMPLE_URL}: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * The WAV in 100 ms slices, one every 100 ms, as a microphone would send it. The sample is
 * 44.1 kHz 16-bit mono (88 200 bytes a second, read from its header on 2026-12-03); Deepgram
 * reads the WAV container itself, so no encoding is passed.
 */
async function* paced(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
  const slice = 8820;
  for (let offset = 0; offset < bytes.length; offset += slice) {
    yield bytes.subarray(offset, offset + slice);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe.skipIf(apiKey === "")("live: Deepgram", () => {
  beforeAll(async () => {
    audio = await loadAudio();
  }, TIMEOUT);

  it("transcribes the spacewalk sample through /v1/listen", { timeout: TIMEOUT }, async () => {
    const result = await createDeepgramTranscriber({ apiKey, timeoutMs: TIMEOUT })({
      data: audio,
      mediaType: "audio/wav",
    });

    expect(result.text.toLowerCase()).toContain("spacewalk");
    expect(result.requestId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("refuses a wrong key as unauthorized without echoing it", { timeout: TIMEOUT }, async () => {
    const wrongKey = "0000000000000000000000000000000000000000";

    const err = await createDeepgramTranscriber({ apiKey: wrongKey })({
      data: audio.subarray(0, 64_000),
      mediaType: "audio/wav",
    }).then(
      () => undefined,
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(VoiceProviderFailure);
    expect((err as VoiceProviderFailure).code).toBe("unauthorized");
    expect((err as VoiceProviderFailure).message).not.toContain(wrongKey);
  });

  it("streams the sample over the WebSocket and yields interim, final and turn events", {
    timeout: TIMEOUT,
  }, async () => {
    const transcriber = createDeepgramRealtimeTranscriber({ apiKey });
    const events: RealtimeTranscriptionEvent[] = [];

    for await (const event of transcribeAudioStream(transcriber, paced(audio))) {
      events.push(event);
    }

    const transcripts = events.filter((event) => event.type === "transcript");
    const turns = events.filter((event) => event.type === "turn");
    expect(transcripts.some((event) => !event.isFinal)).toBe(true);
    expect(transcripts.some((event) => event.isFinal)).toBe(true);
    expect(
      turns
        .map((turn) => turn.text)
        .join(" ")
        .toLowerCase(),
    ).toContain("spacewalk");
    expect(events.at(-1)?.type).toBe("metadata");
  });
});
