/**
 * Speech-to-text on the local machine with whisper.cpp's `whisper-cli` (OC-103), behind the same
 * {@link Transcriber} type as the HTTP backends, so no audio leaves the host and no key is needed.
 *
 * One call writes the clip to a fresh temporary directory, runs `whisper-cli` on it as a child
 * process and reads the transcript back from the text file it writes (`-otxt -of <base>`), then
 * removes the directory. The flags are those of whisper.cpp v1.9.5 (`examples/cli/cli.cpp`):
 * `-m` model, `-f` input, `-l` language (`auto` detects it), `-t` threads, `-np` no prints,
 * `-nt` no timestamps.
 *
 * whisper-cli decodes WAV, MP3, FLAC and Ogg Vorbis itself (miniaudio and stb_vorbis in
 * `examples/common-whisper.cpp`), but not Opus or AAC, which is what voice notes are: Telegram and
 * WhatsApp send Opus in Ogg, Signal sends AAC. A clip in any format other than WAV, MP3 or FLAC is
 * first converted to 16 kHz mono 16-bit WAV with `ffmpeg`, under the same deadline.
 *
 * Failures reject with a {@link VoiceProviderFailure} (`operation: "transcription"`):
 * `binary_not_found` when `whisper-cli` or `ffmpeg` is not installed, `process_failed` when one
 * exits non-zero (with its exit code and the last 300 characters of its stderr), `timeout`,
 * `aborted`, and the clip checks the HTTP backends share (`empty_audio`, `too_large`,
 * `unsupported_audio_type`, `empty_transcript`).
 */

import { execFile } from "node:child_process";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { callSignal, VoiceProviderFailure } from "./internal/audio-api.js";
import { requirePositiveInteger } from "./internal/fixed-origin-client.js";
import {
  type AudioClip,
  checkClip,
  DEFAULT_MAX_TRANSCRIPTION_AUDIO_BYTES,
  type Transcriber,
  type Transcription,
} from "./transcription.js";

/** Default deadline of one call, conversion and transcription together: 5 minutes. */
export const DEFAULT_WHISPER_CLI_TIMEOUT_MS = 300_000;

/** The formats whisper-cli decodes without ffmpeg. Ogg is left out: a voice note's Ogg is Opus. */
const NATIVE_FORMATS: ReadonlySet<string> = new Set(["wav", "mp3", "flac"]);

/** How much of a child's stderr a failure keeps. */
const STDERR_TAIL_CHARS = 300;

/** The most output read from a child's stdout or stderr before it is cut. */
const MAX_PROCESS_OUTPUT_BYTES = 4 * 1024 * 1024;

/** Options for {@link createWhisperCliTranscriber}. */
export interface WhisperCliTranscriberOptions {
  /** Path to a whisper.cpp model file, such as `ggml-base.bin`. Required; checked at each call. */
  modelPath: string;
  /** Path or name of the `whisper-cli` binary. Omitted ⇒ `whisper-cli`, looked up on `PATH`. */
  binaryPath?: string;
  /** Path or name of `ffmpeg`, used for clips that are not WAV, MP3 or FLAC. Omitted ⇒ `ffmpeg`. */
  ffmpegPath?: string;
  /** ISO-639-1 language of the speech, such as `en` or `pt`. Omitted ⇒ `auto` (detected). */
  language?: string;
  /** CPU threads whisper-cli uses. Omitted ⇒ whisper-cli's own default. */
  threads?: number;
  /** Deadline of one call, conversion included. Omitted ⇒ {@link DEFAULT_WHISPER_CLI_TIMEOUT_MS}. */
  timeoutMs?: number;
  /** Largest clip transcribed. Omitted ⇒ {@link DEFAULT_MAX_TRANSCRIPTION_AUDIO_BYTES}. */
  maxAudioBytes?: number;
}

interface ResolvedWhisperCli {
  readonly modelPath: string;
  readonly binaryPath: string;
  readonly ffmpegPath: string;
  readonly language: string;
  readonly threads: number | undefined;
  readonly timeoutMs: number;
  readonly maxAudioBytes: number;
}

const FACTORY = "createWhisperCliTranscriber";

function nonBlank(name: string, value: string | undefined, fallback: string): string {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || value.trim() === "") {
    throw new RangeError(`${FACTORY}: ${name} must be a non-empty string`);
  }
  return value;
}

function resolveOptions(opts: WhisperCliTranscriberOptions): ResolvedWhisperCli {
  if (typeof opts?.modelPath !== "string" || opts.modelPath.trim() === "") {
    throw new RangeError(`${FACTORY}: modelPath must be the path of a whisper.cpp model file`);
  }
  return {
    modelPath: opts.modelPath,
    binaryPath: nonBlank("binaryPath", opts.binaryPath, "whisper-cli"),
    ffmpegPath: nonBlank("ffmpegPath", opts.ffmpegPath, "ffmpeg"),
    language: nonBlank("language", opts.language, "auto"),
    threads:
      opts.threads === undefined
        ? undefined
        : requirePositiveInteger(FACTORY, "threads", opts.threads),
    timeoutMs: requirePositiveInteger(
      FACTORY,
      "timeoutMs",
      opts.timeoutMs ?? DEFAULT_WHISPER_CLI_TIMEOUT_MS,
    ),
    maxAudioBytes: requirePositiveInteger(
      FACTORY,
      "maxAudioBytes",
      opts.maxAudioBytes ?? DEFAULT_MAX_TRANSCRIPTION_AUDIO_BYTES,
    ),
  };
}

/**
 * Build a transcriber that runs whisper.cpp's `whisper-cli` on the local machine.
 *
 * Throws `RangeError` at build time on a missing `modelPath`, a blank path or language, or a
 * limit that is not a positive integer. A model file that does not exist is reported per call,
 * as `invalid_request` with `reason: "model_not_found"`, before any process starts.
 */
export function createWhisperCliTranscriber(opts: WhisperCliTranscriberOptions): Transcriber {
  const resolved = resolveOptions(opts);
  return async (clip, options = {}) => {
    const format = checkClip(clip, resolved.maxAudioBytes);
    await requireModel(resolved.modelPath);
    const signal = callSignal(resolved.timeoutMs, options.signal);
    const dir = await mkdtemp(join(tmpdir(), "loopzero-whisper-"));
    try {
      return await transcribeIn(dir, clip, format, resolved, signal);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
}

/** Write, convert when needed, transcribe and read back, all inside `dir`. */
async function transcribeIn(
  dir: string,
  clip: AudioClip,
  format: string,
  resolved: ResolvedWhisperCli,
  signal: AbortSignal,
): Promise<Transcription> {
  const source = join(dir, `input.${format}`);
  await writeFile(source, clip.data);
  let input = source;
  if (!NATIVE_FORMATS.has(format)) {
    input = join(dir, "input-16k.wav");
    await runChild(
      resolved.ffmpegPath,
      [
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        source,
        "-ar",
        "16000",
        "-ac",
        "1",
        "-c:a",
        "pcm_s16le",
        input,
      ],
      signal,
      resolved.timeoutMs,
    );
  }
  const outputBase = join(dir, "transcript");
  await runChild(
    resolved.binaryPath,
    [
      "-m",
      resolved.modelPath,
      "-f",
      input,
      "-l",
      resolved.language,
      ...(resolved.threads === undefined ? [] : ["-t", String(resolved.threads)]),
      "-np",
      "-nt",
      "-otxt",
      "-of",
      outputBase,
    ],
    signal,
    resolved.timeoutMs,
  );
  return transcriptOf(await readTranscript(`${outputBase}.txt`));
}

async function requireModel(modelPath: string): Promise<void> {
  try {
    await access(modelPath);
  } catch {
    // The access error only restates the path, which the failure carries.
    throw new VoiceProviderFailure("transcription", "invalid_request", {
      reason: "model_not_found",
      model_path: modelPath,
    });
  }
}

/** The error `execFile` hands its callback: a spawn error, an abort, or a non-zero exit. */
interface ChildError extends Error {
  code?: string | number;
  signal?: string | null;
}

/** Run `file` with `args`; resolve on exit 0, reject with the {@link VoiceProviderFailure} it is. */
function runChild(
  file: string,
  args: readonly string[],
  signal: AbortSignal,
  timeoutMs: number,
): Promise<void> {
  if (signal.aborted) return Promise.reject(abortFailure(signal, timeoutMs));
  return new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      { signal, killSignal: "SIGKILL", maxBuffer: MAX_PROCESS_OUTPUT_BYTES, windowsHide: true },
      (error, _stdout, stderr) => {
        if (error === null) {
          resolve();
          return;
        }
        reject(childFailure(error as ChildError, file, String(stderr), signal, timeoutMs));
      },
    );
  });
}

function childFailure(
  error: ChildError,
  file: string,
  stderr: string,
  signal: AbortSignal,
  timeoutMs: number,
): VoiceProviderFailure {
  if (signal.aborted) return abortFailure(signal, timeoutMs);
  if (error.code === "ENOENT" || error.code === "EACCES") {
    return new VoiceProviderFailure("transcription", "binary_not_found", {
      binary: file,
      reason: String(error.code),
    });
  }
  return new VoiceProviderFailure("transcription", "process_failed", {
    binary: file,
    exit_code: typeof error.code === "number" ? error.code : null,
    signal: typeof error.signal === "string" ? error.signal : null,
    stderr_tail: stderr.trim().slice(-STDERR_TAIL_CHARS),
  });
}

/** `timeout` when the deadline fired, `aborted` when the caller cancelled. */
function abortFailure(signal: AbortSignal, timeoutMs: number): VoiceProviderFailure {
  const reason = signal.reason as { name?: unknown } | undefined;
  return reason?.name === "TimeoutError"
    ? new VoiceProviderFailure("transcription", "timeout", { timeout_ms: timeoutMs })
    : new VoiceProviderFailure("transcription", "aborted");
}

async function readTranscript(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch {
    // whisper-cli exited 0 and wrote no text file: an answer this module cannot read.
    throw new VoiceProviderFailure("transcription", "invalid_response", {
      reason: "no_transcript_file",
    });
  }
}

/** The transcript as whisper-cli writes it: one line per segment, joined with spaces. */
function transcriptOf(text: string): Transcription {
  const joined = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .join(" ");
  if (joined === "") throw new VoiceProviderFailure("transcription", "empty_transcript");
  return { text: joined };
}
