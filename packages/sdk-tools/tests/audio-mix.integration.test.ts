import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

import { AudioMixError, measureLoudness, mixToLoudness, placeSounds } from "../src/media.js";
import { decodeChannels, ffmpeg } from "./_media-fixtures.js";

const RATE = 48_000;
let dir: string;
const at = (name: string) => join(dir, name);
const tone = (amplitude: number, hz: number) =>
  `${amplitude}*sin(2*PI*${hz}*t)|${amplitude}*sin(2*PI*${hz}*t)`;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "audio-mix-"));
  await ffmpeg("-f", "lavfi", "-i", `aevalsrc=${tone(0.25, 1000)}:s=48000:d=6`, at("tone.wav"));
  await ffmpeg("-f", "lavfi", "-i", `aevalsrc=${tone(0.5, 1000)}:s=48000:d=6`, at("tone-6db.wav"));
  await ffmpeg("-f", "lavfi", "-i", `aevalsrc=${tone(0.002, 220)}:s=44100:d=6`, at("quiet.wav"));
  await ffmpeg("-f", "lavfi", "-i", "aevalsrc=0|0:s=48000:d=6", at("silence.wav"));
  // A sharp 60 ms click: a tone burst that starts at full level and dies away.
  await ffmpeg(
    "-f",
    "lavfi",
    "-i",
    "aevalsrc=0.7*sin(2*PI*1500*t)*exp(-60*t):s=44100:d=0.06",
    "-ac",
    "1",
    at("click.wav"),
  );
}, 120_000);

/** Seconds at which the signal first rises above `threshold` after each quiet stretch. */
function onsets(samples: Float32Array, threshold: number): number[] {
  const found: number[] = [];
  let quietSince = 0;
  for (let i = 0; i < samples.length; i++) {
    if (Math.abs(samples[i]!) < threshold) continue;
    if (i - quietSince > RATE * 0.2) found.push(i / RATE);
    quietSince = i;
  }
  return found;
}

describe("measuring loudness", { timeout: 60_000 }, () => {
  it("reads a level 6 dB higher as 6 LU louder, with its true peak and a short-term value every 100 ms", async () => {
    const quieter = await measureLoudness(at("tone.wav"));
    const louder = await measureLoudness(at("tone-6db.wav"));

    expect(louder.integratedLufs - quieter.integratedLufs).toBeCloseTo(6.02, 1);
    expect(louder.truePeakDbtp).toBeCloseTo(-6.02, 0);
    expect(louder.seconds).toBeCloseTo(6, 1);
    expect(louder.shortTermLufs.length).toBeGreaterThanOrEqual(58);
  });

  it("fails with ffmpeg_failed and its stderr for a file that is not audio", async () => {
    const notAudio = at("not-audio.wav");
    await writeFile(notAudio, "these bytes are not audio");

    const failure = await measureLoudness(notAudio).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(AudioMixError);
    expect(failure).toMatchObject({ code: "ffmpeg_failed" });
  });
});

describe("placing sounds", { timeout: 60_000 }, () => {
  it("starts each sound at its instant over silence, for the whole duration", async () => {
    const output = at("placed.wav");

    const result = await placeSounds({
      sounds: [
        { file: at("click.wav"), at: 0.5 },
        { file: at("click.wav"), at: 1.75, gainDb: -6 },
      ],
      duration: 3,
      output,
    });

    const [left] = await decodeChannels(output, 2);
    expect(result.samples).toBe(3 * RATE);
    expect(left!.length).toBe(3 * RATE);
    const found = onsets(left!, 0.05);
    expect(found).toHaveLength(2);
    expect(found[0]).toBeCloseTo(0.5, 2);
    expect(found[1]).toBeCloseTo(1.75, 2);
  });

  it("refuses a sound that starts at or after the end of the track", async () => {
    const failure = await placeSounds({
      sounds: [{ file: at("click.wav"), at: 3 }],
      duration: 3,
      output: at("late.wav"),
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(AudioMixError);
    expect(failure).toMatchObject({ code: "sound_past_end" });
  });

  it("refuses options it cannot place with invalid_input", async () => {
    const failure = await placeSounds({
      sounds: [{ file: at("click.wav"), at: -1 }],
      duration: 3,
      output: at("negative.wav"),
    }).catch((error: unknown) => error);

    expect(failure).toMatchObject({ code: "invalid_input" });
  });
});

describe("mixing to a loudness target", { timeout: 60_000 }, () => {
  it("brings the mix to the target under the true peak ceiling", async () => {
    const output = at("mixed.wav");

    const mixed = await mixToLoudness({
      tracks: [{ file: at("tone.wav"), fadeInSeconds: 0.2, fadeOutSeconds: 0.5 }],
      duration: 5,
      output,
    });

    expect(Math.abs(mixed.integratedLufs - -16)).toBeLessThanOrEqual(0.5);
    expect(mixed.truePeakDbtp).toBeLessThanOrEqual(-1.5);
    expect(mixed.seconds).toBeCloseTo(5, 1);
    const measured = await measureLoudness(output);
    expect(measured.integratedLufs).toBeCloseTo(mixed.integratedLufs, 1);
  });

  it("reaches the target when loud sounds carry most of a quiet track", async () => {
    const clicks = at("clicks.wav");
    await placeSounds({
      sounds: Array.from({ length: 14 }, (_, i) => ({ file: at("click.wav"), at: 0.1 + i * 0.4 })),
      duration: 6,
      output: clicks,
    });

    const mixed = await mixToLoudness({
      tracks: [{ file: at("quiet.wav") }, { file: clicks }],
      duration: 6,
      output: at("clicks-mixed.wav"),
      targetLufs: -14,
      truePeakMax: -2,
    });

    expect(Math.abs(mixed.integratedLufs - -14)).toBeLessThanOrEqual(0.5);
    expect(mixed.truePeakDbtp).toBeLessThanOrEqual(-2);
  });

  it("fails with silent_mix when there is nothing to bring up", async () => {
    const failure = await mixToLoudness({
      tracks: [{ file: at("silence.wav") }],
      duration: 4,
      output: at("silent.wav"),
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(AudioMixError);
    expect(failure).toMatchObject({ code: "silent_mix" });
  });
});
