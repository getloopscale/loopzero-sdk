/**
 * Loudness for films and other delivered media: measure a file by EBU R 128, place short sounds
 * at their instants on a silent track, and mix tracks to an integrated loudness under a true
 * peak ceiling.
 *
 * Sounds and tracks are summed in TypeScript, so the same inputs give the same samples. ffmpeg
 * decodes the inputs, measures with `ebur128` and runs the true peak limiter (`alimiter` at four
 * times the rate, so peaks between samples are caught).
 */
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { applyFades, dbToGain, secondsToSamples } from "./internal/dsp-envelope.js";
import { parseMediaOptions } from "./internal/media-options.js";
import {
  MediaProcessError,
  runMediaProcess,
  runMediaProcessWithLog,
} from "./internal/media-process.js";
import { type DecodeFailure, decodePcm, encodeFloatWav } from "./internal/pcm-io.js";
import { AudioMixError } from "./media-errors.js";

/** Every input is resampled to this rate, and every track is written at it. */
export const AUDIO_MIX_SAMPLE_RATE = 48_000;
const CHANNELS = 2;
const LIMITER_RATE = AUDIO_MIX_SAMPLE_RATE * 4;
const MIX_ATTEMPTS = 6;
/** Below this integrated loudness a mix is treated as silence: ebur128's gate is -70 LUFS. */
const SILENT_LUFS = -70;

export interface LoudnessMeasure {
  readonly seconds: number;
  readonly integratedLufs: number;
  readonly truePeakDbtp: number;
  readonly rangeLu: number;
  /** Short-term loudness every 100 ms; -120 where ebur128 reports minus infinity. */
  readonly shortTermLufs: readonly number[];
}

const decodeFailure: DecodeFailure = (file, error) =>
  new AudioMixError(
    "decode_failed",
    `ffmpeg could not decode ${file}: ${error.stderr}`,
    { stderr: error.stderr },
    { cause: error },
  );

async function ffmpegLog(args: readonly string[], what: string): Promise<string> {
  try {
    return (await runMediaProcessWithLog("ffmpeg", args)).stderr;
  } catch (error) {
    if (!(error instanceof MediaProcessError)) throw error;
    throw new AudioMixError(
      "ffmpeg_failed",
      `ffmpeg could not ${what}: ${error.stderr}`,
      { stderr: error.stderr },
      { cause: error },
    );
  }
}

function lastNumber(text: string, label: RegExp, file: string): number {
  const match = [...text.matchAll(label)].at(-1);
  const value = match?.[1] === "-inf" ? Number.NEGATIVE_INFINITY : Number(match?.[1]);
  if (!match || Number.isNaN(value))
    throw new AudioMixError("ffmpeg_failed", `ebur128 reported no ${label.source} for ${file}`, {
      stderr: text.slice(-1500),
    });
  return value;
}

async function audioSeconds(file: string): Promise<number> {
  let out: Buffer;
  try {
    out = await runMediaProcess("ffprobe", [
      "-v",
      "error",
      "-select_streams",
      "a:0",
      "-show_entries",
      "stream=duration:format=duration",
      "-of",
      "json",
      file,
    ]);
  } catch (error) {
    if (!(error instanceof MediaProcessError)) throw error;
    throw new AudioMixError(
      "ffmpeg_failed",
      `ffprobe could not read ${file}: ${error.stderr}`,
      { stderr: error.stderr },
      { cause: error },
    );
  }
  const probed = probeSchema.parse(JSON.parse(out.toString("utf8")));
  const seconds = Number(probed.streams?.[0]?.duration ?? probed.format?.duration);
  if (!(seconds > 0))
    throw new AudioMixError("ffmpeg_failed", `ffprobe reported no audio length for ${file}`);
  return seconds;
}

const probeSchema = z.object({
  streams: z.array(z.object({ duration: z.string().optional() })).optional(),
  format: z.object({ duration: z.string().optional() }).optional(),
});

/** The EBU R 128 loudness of the audio in `file`, with its short-term curve. */
export async function measureLoudness(file: string): Promise<LoudnessMeasure> {
  const log = await ffmpegLog(
    [
      "-nostdin",
      "-nostats",
      "-i",
      file,
      "-map",
      "0:a:0",
      "-af",
      "ebur128=peak=true:metadata=1,ametadata=print:key=lavfi.r128.S",
      "-f",
      "null",
      "-",
    ],
    `measure the loudness of ${file}`,
  );
  const shortTermLufs = [...log.matchAll(/lavfi\.r128\.S=(-?[\d.]+|-inf)/g)].map((match) =>
    match[1] === "-inf" ? -120 : Number(match[1]),
  );
  const summary = log.slice(log.lastIndexOf("Summary:"));
  return {
    seconds: await audioSeconds(file),
    integratedLufs: lastNumber(summary, /I:\s+(-?[\d.]+|-inf) LUFS/g, file),
    truePeakDbtp: lastNumber(summary, /Peak:\s+(-?[\d.]+|-inf) dBFS/g, file),
    rangeLu: lastNumber(summary, /LRA:\s+(-?[\d.]+) LU/g, file),
    shortTermLufs,
  };
}

const finite = z.number().finite();
const filePath = z.string().min(1);

export interface PlacedSound {
  /** Any audio file ffmpeg can read; mixed to stereo. */
  readonly file: string;
  /** Seconds into the track where the sound's first sample lands. */
  readonly at: number;
  /** Gain applied to the sound, in dB. Default 0. */
  readonly gainDb?: number;
}

export interface PlaceSoundsOptions {
  readonly sounds: readonly PlacedSound[];
  /** Length of the track in seconds; a sound that runs past it is cut there. */
  readonly duration: number;
  /** Where the stereo 48 kHz 32-bit float WAV is written. */
  readonly output: string;
}

const placeSchema = z.object({
  sounds: z.array(
    z.object({ file: filePath, at: finite.nonnegative(), gainDb: finite.optional() }),
  ),
  duration: finite.positive(),
  output: filePath,
});

/** Writes atomically: the file appears at `output` only once it is whole. */
async function writeWav(output: string, channels: readonly Float32Array[]): Promise<void> {
  const part = join(dirname(output), `.${Date.now()}-${process.pid}.part.wav`);
  await writeFile(part, encodeFloatWav(channels, AUDIO_MIX_SAMPLE_RATE));
  await rename(part, output);
}

/**
 * A silent track `duration` seconds long with each sound starting at its instant. Sounds that
 * overlap add up; nothing is normalized, so the caller's gains are the levels heard.
 */
export async function placeSounds(
  options: PlaceSoundsOptions,
): Promise<{ output: string; samples: number }> {
  const { sounds, duration, output } = parseMediaOptions(
    placeSchema,
    options,
    (message) => new AudioMixError("invalid_input", message),
  );
  const late = sounds.find((sound) => sound.at >= duration);
  if (late)
    throw new AudioMixError(
      "sound_past_end",
      `${late.file} starts at ${late.at} s, at or after the end of the ${duration} s track`,
    );
  const samples = secondsToSamples(duration, AUDIO_MIX_SAMPLE_RATE);
  const track = Array.from({ length: CHANNELS }, () => new Float32Array(samples));
  const decoded = new Map<string, Promise<Float32Array[]>>();
  for (const sound of sounds) {
    if (!decoded.has(sound.file))
      decoded.set(
        sound.file,
        decodePcm(sound.file, CHANNELS, AUDIO_MIX_SAMPLE_RATE, decodeFailure),
      );
    const channels = await decoded.get(sound.file)!;
    const start = secondsToSamples(sound.at, AUDIO_MIX_SAMPLE_RATE);
    const gain = dbToGain(sound.gainDb ?? 0);
    channels.forEach((channel, c) => {
      const into = track[c]!;
      const end = Math.min(channel.length, samples - start);
      for (let i = 0; i < end; i++) into[start + i] = into[start + i]! + channel[i]! * gain;
    });
  }
  await writeWav(output, track);
  return { output, samples };
}

export interface LoudnessTrack {
  /** Any audio file ffmpeg can read; mixed to stereo, cut or padded with silence to fit. */
  readonly file: string;
  /** Gain applied to this track before the sum, in dB. Default 0. */
  readonly gainDb?: number;
  /** A linear fade in over this many seconds. Default 0. */
  readonly fadeInSeconds?: number;
  /** A linear fade out over this many seconds, ending at `duration`. Default 0. */
  readonly fadeOutSeconds?: number;
}

export interface MixToLoudnessOptions {
  readonly tracks: readonly LoudnessTrack[];
  /** Length of the mix in seconds. */
  readonly duration: number;
  /** Where the stereo 48 kHz 32-bit float WAV is written. */
  readonly output: string;
  /** Integrated loudness to reach, in LUFS. Default -16, the usual web target. */
  readonly targetLufs?: number;
  /** True peak the mix must stay under, in dBTP. Default -1.5. */
  readonly truePeakMax?: number;
  /** How far from the target the integrated loudness may land, in LU. Default 0.5. */
  readonly toleranceLu?: number;
}

const mixSchema = z.object({
  tracks: z
    .array(
      z.object({
        file: filePath,
        gainDb: finite.optional(),
        fadeInSeconds: finite.nonnegative().optional(),
        fadeOutSeconds: finite.nonnegative().optional(),
      }),
    )
    .min(1),
  duration: finite.positive(),
  output: filePath,
  targetLufs: finite.max(0).default(-16),
  truePeakMax: finite.max(0).default(-1.5),
  toleranceLu: finite.positive().default(0.5),
});

type ParsedTrack = z.output<typeof mixSchema>["tracks"][number];

/** The tracks decoded, fitted to `duration`, faded, set to their gains and added up. */
async function sumTracks(
  tracks: readonly ParsedTrack[],
  duration: number,
): Promise<Float32Array[]> {
  const samples = secondsToSamples(duration, AUDIO_MIX_SAMPLE_RATE);
  const sum = Array.from({ length: CHANNELS }, () => new Float32Array(samples));
  for (const track of tracks) {
    const channels = await decodePcm(track.file, CHANNELS, AUDIO_MIX_SAMPLE_RATE, decodeFailure);
    const gain = dbToGain(track.gainDb ?? 0);
    channels.forEach((channel, c) => {
      const fitted = new Float32Array(samples);
      fitted.set(channel.subarray(0, samples));
      const faded = applyFades(
        fitted,
        secondsToSamples(track.fadeInSeconds ?? 0, AUDIO_MIX_SAMPLE_RATE),
        secondsToSamples(track.fadeOutSeconds ?? 0, AUDIO_MIX_SAMPLE_RATE),
      );
      const into = sum[c]!;
      for (let i = 0; i < samples; i++) into[i] = into[i]! + faded[i]! * gain;
    });
  }
  return sum;
}

/**
 * Sums `tracks`, then sets one gain on the sum and limits its true peak until the integrated
 * loudness lands within `toleranceLu` of `targetLufs` with the peak under `truePeakMax`. The
 * first gain is read off the sum itself, so loud sounds over a quiet track are counted before
 * anything reaches the limiter.
 */
export async function mixToLoudness(
  options: MixToLoudnessOptions,
): Promise<LoudnessMeasure & { output: string }> {
  const { tracks, duration, output, targetLufs, truePeakMax, toleranceLu } = parseMediaOptions(
    mixSchema,
    options,
    (message) => new AudioMixError("invalid_input", message),
  );
  const sum = await sumTracks(tracks, duration);
  const work = await mkdtemp(join(dirname(output), ".audio-mix-"));
  try {
    const premix = join(work, "premix.wav");
    await writeWav(premix, sum);
    const before = await measureLoudness(premix);
    if (!(before.integratedLufs > SILENT_LUFS))
      throw new AudioMixError(
        "silent_mix",
        `the tracks sum to ${before.integratedLufs} LUFS, too quiet to bring to ${targetLufs} LUFS`,
      );
    let gainDb = targetLufs - before.integratedLufs;
    let ceiling = truePeakMax - 0.5;
    const attempt = join(work, "attempt.wav");
    let last = before;
    for (let round = 1; round <= MIX_ATTEMPTS; round++) {
      await ffmpegLog(
        [
          "-nostdin",
          "-y",
          "-v",
          "error",
          "-i",
          premix,
          "-af",
          `volume=${gainDb.toFixed(3)}dB,aresample=${LIMITER_RATE},alimiter=limit=${dbToGain(ceiling)}:attack=2:release=60:level=disabled,aresample=${AUDIO_MIX_SAMPLE_RATE}`,
          "-c:a",
          "pcm_f32le",
          attempt,
        ],
        "limit the mix",
      );
      last = await measureLoudness(attempt);
      const offTarget = targetLufs - last.integratedLufs;
      const overPeak = last.truePeakDbtp - truePeakMax;
      if (Math.abs(offTarget) <= toleranceLu && overPeak <= 0) {
        await rename(attempt, output);
        return { ...last, output };
      }
      if (Math.abs(offTarget) > toleranceLu) gainDb += offTarget;
      if (overPeak > 0) ceiling -= overPeak + 0.2;
    }
    throw new AudioMixError(
      "loudness_not_reached",
      `the mix ended at ${last.integratedLufs} LUFS and ${last.truePeakDbtp} dBTP after ${MIX_ATTEMPTS} attempts; the target was ${targetLufs} LUFS under ${truePeakMax} dBTP`,
    );
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
