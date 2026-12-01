/**
 * `music_generate` (OC-64): turns a prompt into a music track inside the project root.
 *
 * The track comes from a {@link MusicGenerator} the consumer injects:
 * `createOpenRouterMusicGenerator` (Google Lyria 3) or `createFalMusicGenerator` from this entry,
 * or one of its own. The agent run's cancellation signal is passed through. The file is written
 * under `outputDir` with the confinement of `image_generate`, and `onSaved` hands the app the
 * bytes so it can attach the track to its reply.
 *
 * Return: `{ ok: true, path, mime_type, bytes }` or `{ ok: false, error }` with `error` one of
 * `path_traversal`, `prompt_too_large`, `generation_failed` (with the provider's `code`),
 * `cancelled`, `unsupported_audio_type`, `empty_audio`, `audio_too_large`, `write_failed`.
 */

import type { CustomTool } from "loopzero-sdk";
import { z } from "zod";

import {
  createMediaGenerateTool,
  MEDIA_FILENAME_FIELD,
  type MediaToolOptions,
} from "./internal/media-generate-tool.js";
import type { MediaCallOptions } from "./internal/media-job-http.js";

/** What a music generator is asked for. */
export interface MusicGenerationRequest {
  prompt: string;
  /** Words to sing. Refused together with `instrumental: true`. */
  lyrics?: string;
  /** No vocals. */
  instrumental?: boolean;
  /** Target length in seconds, where the model takes one. */
  durationSeconds?: number;
  /** Encoding. Omitted ⇒ `mp3`. */
  format?: "mp3" | "wav";
}

/** A finished track. */
export interface GeneratedMusic {
  audio: Uint8Array;
  mimeType: string;
  model: string;
  /** The lyrics as sung, when the provider returns them. */
  lyrics?: string;
}

/** A music provider: one call makes one track, or rejects. */
export type MusicGenerator = (
  request: MusicGenerationRequest,
  options?: MediaCallOptions,
) => Promise<GeneratedMusic>;

/** Audio types the tool saves, each with its file extension. */
const AUDIO_EXTENSIONS = new Map<string, string>([
  ["audio/mpeg", "mp3"],
  ["audio/wav", "wav"],
  ["audio/flac", "flac"],
  ["audio/ogg", "ogg"],
]);

/** Default ceiling on the prompt plus lyrics, in UTF-16 code units. A default, not a measured limit. */
export const DEFAULT_MAX_MUSIC_PROMPT_CHARS = 4096;

/** Default ceiling on the track written: 32 MiB. */
export const DEFAULT_MAX_GENERATED_MUSIC_BYTES = 32 * 1024 * 1024;

/** Options for {@link createMusicGenerateTool}. `generate` and `projectRoot` are required. */
export interface CreateMusicGenerateToolOptions extends MediaToolOptions {
  generate: MusicGenerator;
  /** Largest track written. Omitted ⇒ {@link DEFAULT_MAX_GENERATED_MUSIC_BYTES}. */
  maxAudioBytes?: number;
}

/**
 * Build the `music_generate` tool over a caller-supplied provider. Defaults: name
 * `music_generate`, output under `music/`, a ceiling of {@link DEFAULT_MAX_MUSIC_PROMPT_CHARS} on
 * the prompt and the lyrics together.
 */
export function createMusicGenerateTool(opts: CreateMusicGenerateToolOptions): CustomTool {
  return createMediaGenerateTool({
    factory: "createMusicGenerateTool",
    kind: "audio",
    stemPrefix: "music",
    extensions: AUDIO_EXTENSIONS,
    options: opts,
    maxBytes: {
      name: "maxAudioBytes",
      value: opts.maxAudioBytes ?? DEFAULT_MAX_GENERATED_MUSIC_BYTES,
    },
    defaults: {
      name: "music_generate",
      description:
        "Generate a piece of music from a text prompt and save it as an audio file in the project. " +
        "Use when the user asks to compose, make or sing a song or a soundtrack. Returns " +
        "{ ok, path, mime_type, bytes } with the path relative to the project root, or " +
        "{ ok: false, error }.",
      outputDir: "music",
      maxPromptChars: DEFAULT_MAX_MUSIC_PROMPT_CHARS,
    },
    inputSchema: z.object({
      prompt: z.string().min(1).describe("Genre, mood, instruments and tempo of the music."),
      lyrics: z.string().optional().describe("Words to sing. Leave out for instrumental music."),
      instrumental: z.boolean().optional().describe("No vocals."),
      duration_seconds: z.number().positive().optional().describe("Target length in seconds."),
      format: z.enum(["mp3", "wav"]).optional().describe("Audio encoding. Default mp3."),
      filename: MEDIA_FILENAME_FIELD,
    }),
    toCall: (input, signal) => {
      const request: MusicGenerationRequest = {
        prompt: input.prompt,
        ...(input.lyrics === undefined ? {} : { lyrics: input.lyrics }),
        ...(input.instrumental === undefined ? {} : { instrumental: input.instrumental }),
        ...(input.duration_seconds === undefined
          ? {}
          : { durationSeconds: input.duration_seconds }),
        ...(input.format === undefined ? {} : { format: input.format }),
      };
      return {
        // The lyrics reach the provider too, so they count against the same ceiling.
        prompt: `${input.prompt}${input.lyrics ?? ""}`,
        filename: input.filename,
        identity: request,
        produce: async () => {
          const made = await opts.generate(request, { signal });
          return { bytes: made.audio, mimeType: made.mimeType };
        },
      };
    },
  });
}
