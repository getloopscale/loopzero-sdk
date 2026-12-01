import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createMusicGenerateTool,
  createVideoGenerateTool,
  type GeneratedMusic,
  type GeneratedVideo,
  MediaGenerationFailure,
  type MusicGenerator,
  type SavedMedia,
  type VideoGenerator,
} from "../src/media-generation.js";
import { textHandler } from "./text-handler.js";

let root: string;
let outside: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mediagen-"));
  outside = mkdtempSync(join(tmpdir(), "mediagen-out-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

const clip =
  (data = [1, 2, 3], mimeType = "video/mp4"): VideoGenerator =>
  async (): Promise<GeneratedVideo> => ({
    video: new Uint8Array(data),
    mimeType,
    jobId: "job-1",
    model: "m",
  });

const track =
  (data = [7, 8], mimeType = "audio/mpeg"): MusicGenerator =>
  async (): Promise<GeneratedMusic> => ({ audio: new Uint8Array(data), mimeType, model: "m" });

const runVideo = async (
  generate: VideoGenerator,
  input: Record<string, unknown>,
  extra: object = {},
) =>
  JSON.parse(
    await textHandler(createVideoGenerateTool({ projectRoot: root, generate, ...extra }))(
      input as { prompt: string },
    ),
  ) as Record<string, unknown>;

const runMusic = async (
  generate: MusicGenerator,
  input: Record<string, unknown>,
  extra: object = {},
) =>
  JSON.parse(
    await textHandler(createMusicGenerateTool({ projectRoot: root, generate, ...extra }))(
      input as { prompt: string },
    ),
  ) as Record<string, unknown>;

describe("createVideoGenerateTool", () => {
  it("writes_the_clip_under_videos_and_returns_the_relative_path", async () => {
    const result = await runVideo(clip(), { prompt: "a cat", filename: "cat" });

    expect(result).toEqual({ ok: true, path: "videos/cat.mp4", mime_type: "video/mp4", bytes: 3 });
    expect([...readFileSync(join(root, "videos/cat.mp4"))]).toEqual([1, 2, 3]);
  });

  it("hands_the_saved_clip_to_on_saved_for_the_reply", async () => {
    const saved: SavedMedia[] = [];

    await runVideo(
      clip(),
      { prompt: "a cat", filename: "cat" },
      { onSaved: (m: SavedMedia) => saved.push(m) },
    );

    expect(saved).toEqual([
      { path: "videos/cat.mp4", bytes: new Uint8Array([1, 2, 3]), mimeType: "video/mp4" },
    ]);
  });

  it("maps_the_model_input_to_the_generator_request", async () => {
    let seen: unknown;
    const generate: VideoGenerator = async (request) => {
      seen = request;
      return clip()(request);
    };

    await runVideo(generate, {
      prompt: "p",
      duration_seconds: 6,
      aspect_ratio: "9:16",
      resolution: "720p",
      audio: true,
    });

    expect(seen).toEqual({
      prompt: "p",
      durationSeconds: 6,
      aspectRatio: "9:16",
      resolution: "720p",
      audio: true,
    });
  });

  it("passes_the_run_cancellation_signal_to_the_generator", async () => {
    const controller = new AbortController();
    let received: AbortSignal | undefined;
    const tool = createVideoGenerateTool({
      projectRoot: root,
      generate: async (request, options) => {
        received = options?.signal;
        return clip()(request);
      },
    });

    await tool.handler({ prompt: "p" }, { signal: controller.signal });

    expect(received).toBe(controller.signal);
  });

  it("reports_an_aborted_generation_as_cancelled", async () => {
    const result = await runVideo(
      async () => {
        throw new MediaGenerationFailure("video", "aborted", { job_id: "j" });
      },
      { prompt: "p" },
    );

    expect(result).toMatchObject({ ok: false, error: "cancelled", code: "aborted" });
  });

  it("reports_a_provider_failure_as_generation_failed_with_its_code", async () => {
    const result = await runVideo(
      async () => {
        throw new MediaGenerationFailure("video", "payment_required", { status: 402 });
      },
      { prompt: "p" },
    );

    expect(result).toMatchObject({
      ok: false,
      error: "generation_failed",
      code: "payment_required",
    });
  });

  it("refuses_a_prompt_over_the_ceiling_before_calling_the_provider", async () => {
    let called = false;
    const result = await runVideo(
      async (r) => {
        called = true;
        return clip()(r);
      },
      { prompt: "xxxxx" },
      { maxPromptChars: 4 },
    );

    expect(result).toEqual({ ok: false, error: "prompt_too_large", chars: 5, max_chars: 4 });
    expect(called).toBe(false);
  });

  it("refuses_a_traversing_filename_without_writing", async () => {
    const result = await runVideo(clip(), { prompt: "p", filename: "../escape" });

    expect(result).toMatchObject({ ok: false, error: "path_traversal" });
    expect(existsSync(join(root, "videos"))).toBe(false);
  });

  it("refuses_an_output_dir_that_is_a_symlink_out_of_the_root", async () => {
    symlinkSync(outside, join(root, "videos"));

    const result = await runVideo(clip(), { prompt: "p", filename: "c" });

    expect(result.ok).toBe(false);
    expect(existsSync(join(outside, "c.mp4"))).toBe(false);
  });

  it("refuses_a_video_type_it_cannot_save", async () => {
    const result = await runVideo(clip([1], "video/x-msvideo"), { prompt: "p" });

    expect(result).toEqual({
      ok: false,
      error: "unsupported_video_type",
      mime_type: "video/x-msvideo",
    });
  });

  it("refuses_an_empty_clip", async () => {
    const result = await runVideo(clip([]), { prompt: "p" });

    expect(result).toEqual({ ok: false, error: "empty_video" });
  });

  it("accepts_a_clip_of_exactly_max_video_bytes", async () => {
    const result = await runVideo(clip([1, 2, 3]), { prompt: "p" }, { maxVideoBytes: 3 });

    expect(result.ok).toBe(true);
  });

  it("refuses_a_clip_one_byte_over_max_video_bytes", async () => {
    const result = await runVideo(clip([1, 2, 3, 4]), { prompt: "p" }, { maxVideoBytes: 3 });

    expect(result).toEqual({ ok: false, error: "video_too_large", bytes: 4, max_bytes: 3 });
  });

  it("derives_different_default_stems_for_different_durations", async () => {
    const a = await runVideo(clip(), { prompt: "same", duration_seconds: 4 });
    const b = await runVideo(clip(), { prompt: "same", duration_seconds: 8 });

    expect(a.path).toMatch(/^videos\/video-[0-9a-f]{8}\.mp4$/);
    expect(a.path).not.toBe(b.path);
  });

  it("throws_at_build_time_on_a_non_integer_limit", () => {
    expect(() =>
      createVideoGenerateTool({ projectRoot: root, generate: clip(), maxVideoBytes: 1.5 }),
    ).toThrow("createVideoGenerateTool: maxVideoBytes must be a positive integer, got 1.5");
  });
});

describe("createMusicGenerateTool", () => {
  it("writes_the_track_under_music_and_returns_the_relative_path", async () => {
    const result = await runMusic(track(), { prompt: "jazz", filename: "jazz" });

    expect(result).toEqual({ ok: true, path: "music/jazz.mp3", mime_type: "audio/mpeg", bytes: 2 });
    expect([...readFileSync(join(root, "music/jazz.mp3"))]).toEqual([7, 8]);
  });

  it("maps_the_model_input_to_the_generator_request", async () => {
    let seen: unknown;
    await runMusic(
      async (request) => {
        seen = request;
        return track()(request);
      },
      { prompt: "p", lyrics: "la", duration_seconds: 30, format: "wav" },
    );

    expect(seen).toEqual({ prompt: "p", lyrics: "la", durationSeconds: 30, format: "wav" });
  });

  it("counts_the_lyrics_against_the_prompt_ceiling", async () => {
    const result = await runMusic(track(), { prompt: "ab", lyrics: "cde" }, { maxPromptChars: 4 });

    expect(result).toEqual({ ok: false, error: "prompt_too_large", chars: 5, max_chars: 4 });
  });

  it("refuses_an_audio_type_it_cannot_save", async () => {
    const result = await runMusic(track([1], "audio/x-ms-wma"), { prompt: "p" });

    expect(result).toEqual({
      ok: false,
      error: "unsupported_audio_type",
      mime_type: "audio/x-ms-wma",
    });
  });

  it("refuses_a_track_over_max_audio_bytes", async () => {
    const result = await runMusic(track([1, 2, 3]), { prompt: "p" }, { maxAudioBytes: 2 });

    expect(result).toEqual({ ok: false, error: "audio_too_large", bytes: 3, max_bytes: 2 });
  });

  it("does_not_call_on_saved_when_nothing_was_written", async () => {
    const saved: SavedMedia[] = [];

    await runMusic(track([]), { prompt: "p" }, { onSaved: (m: SavedMedia) => saved.push(m) });

    expect(saved).toEqual([]);
  });
});
