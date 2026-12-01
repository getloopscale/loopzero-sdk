/**
 * `video_generate` (OC-64): turns a prompt into a video file inside the project root.
 *
 * The clip comes from a {@link VideoGenerator} the consumer injects: `createOpenRouterVideoGenerator`
 * or `createFalVideoGenerator` from this entry, or one of its own. Generators run a provider job to
 * its end (submit, poll, download) under their own deadline, and the tool passes the agent run's
 * cancellation signal through, so cancelling the run stops the job. The file is written under
 * `outputDir` with the confinement of `image_generate`, and `onSaved` hands the app the bytes so it
 * can attach the clip to its reply.
 *
 * Return: `{ ok: true, path, mime_type, bytes }` or `{ ok: false, error }` with `error` one of
 * `path_traversal`, `prompt_too_large`, `generation_failed` (with the provider's `code`),
 * `cancelled`, `unsupported_video_type`, `empty_video`, `video_too_large`, `write_failed`.
 */

import type { CustomTool } from "loopzero-sdk";
import { z } from "zod";

import {
  createMediaGenerateTool,
  MEDIA_FILENAME_FIELD,
  type MediaToolOptions,
} from "./internal/media-generate-tool.js";
import type { MediaCallOptions } from "./internal/media-job-http.js";

/** What a video generator is asked for. Every field but `prompt` is a hint a model may ignore. */
export interface VideoGenerationRequest {
  prompt: string;
  /** Length in whole seconds; providers accept only some values (`GET /videos/models` lists them). */
  durationSeconds?: number;
  /** Such as `16:9` or `9:16`. */
  aspectRatio?: string;
  /** Such as `480p`, `720p` or `1080p`. */
  resolution?: string;
  /** Ask for a soundtrack, on the models that make one. */
  audio?: boolean;
}

/** A finished clip. */
export interface GeneratedVideo {
  video: Uint8Array;
  mimeType: string;
  /** The provider's job id. */
  jobId: string;
  model: string;
}

/** A video provider: one call runs one job to its end, or rejects. */
export type VideoGenerator = (
  request: VideoGenerationRequest,
  options?: MediaCallOptions,
) => Promise<GeneratedVideo>;

/** Video types the tool saves, each with its file extension. */
const VIDEO_EXTENSIONS = new Map<string, string>([
  ["video/mp4", "mp4"],
  ["video/webm", "webm"],
  ["video/quicktime", "mov"],
]);

/** Default ceiling on the prompt sent to the provider, in UTF-16 code units. A default, not a measured limit. */
export const DEFAULT_MAX_VIDEO_PROMPT_CHARS = 4096;

/** Default ceiling on the clip written: 16 MiB, OpenClaw's shared video media limit. */
export const DEFAULT_MAX_GENERATED_VIDEO_BYTES = 16 * 1024 * 1024;

/** Options for {@link createVideoGenerateTool}. `generate` and `projectRoot` are required. */
export interface CreateVideoGenerateToolOptions extends MediaToolOptions {
  generate: VideoGenerator;
  /** Largest clip written. Omitted ⇒ {@link DEFAULT_MAX_GENERATED_VIDEO_BYTES}. A clip of exactly this size fits. */
  maxVideoBytes?: number;
}

/**
 * Build the `video_generate` tool over a caller-supplied provider. Defaults: name `video_generate`,
 * output under `videos/`, prompt ceiling {@link DEFAULT_MAX_VIDEO_PROMPT_CHARS}.
 */
export function createVideoGenerateTool(opts: CreateVideoGenerateToolOptions): CustomTool {
  return createMediaGenerateTool({
    factory: "createVideoGenerateTool",
    kind: "video",
    stemPrefix: "video",
    extensions: VIDEO_EXTENSIONS,
    options: opts,
    maxBytes: {
      name: "maxVideoBytes",
      value: opts.maxVideoBytes ?? DEFAULT_MAX_GENERATED_VIDEO_BYTES,
    },
    defaults: {
      name: "video_generate",
      description:
        "Generate a short video clip from a text prompt and save it as a file in the project. Use " +
        "when the user asks to make, film or animate a video. A clip takes from half a minute to " +
        "several minutes. Returns { ok, path, mime_type, bytes } with the path relative to the " +
        "project root, or { ok: false, error }.",
      outputDir: "videos",
      maxPromptChars: DEFAULT_MAX_VIDEO_PROMPT_CHARS,
    },
    inputSchema: z.object({
      prompt: z.string().min(1).describe("What the video should show, scene and motion."),
      duration_seconds: z.number().int().positive().optional().describe("Length in seconds."),
      aspect_ratio: z.string().optional().describe("Such as 16:9 or 9:16."),
      resolution: z.string().optional().describe("Such as 480p, 720p or 1080p."),
      audio: z.boolean().optional().describe("Also generate a soundtrack, where supported."),
      filename: MEDIA_FILENAME_FIELD,
    }),
    toCall: (input, signal) => {
      const request: VideoGenerationRequest = {
        prompt: input.prompt,
        ...(input.duration_seconds === undefined
          ? {}
          : { durationSeconds: input.duration_seconds }),
        ...(input.aspect_ratio === undefined ? {} : { aspectRatio: input.aspect_ratio }),
        ...(input.resolution === undefined ? {} : { resolution: input.resolution }),
        ...(input.audio === undefined ? {} : { audio: input.audio }),
      };
      return {
        prompt: input.prompt,
        filename: input.filename,
        identity: request,
        produce: async () => {
          const made = await opts.generate(request, { signal });
          return { bytes: made.video, mimeType: made.mimeType };
        },
      };
    },
  });
}
