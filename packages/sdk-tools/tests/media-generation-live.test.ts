/**
 * The media generation backends against the real providers, with no fake in between.
 *
 * Skipped unless one of these is set, after the `LOOPZERO_LIVE_*` convention of
 * `voice-backends-live.test.ts`:
 * - `LOOPZERO_LIVE_VIDEO=1`: one clip through OpenRouter's `/videos` job API. Needs
 *   `OPENROUTER_API_KEY`. Model `x-ai/grok-imagine-video` at 1 second and 480p, about US$0.05 on
 *   2026-12-01 (`LOOPZERO_LIVE_VIDEO_MODEL`, `LOOPZERO_LIVE_VIDEO_DURATION`,
 *   `LOOPZERO_LIVE_VIDEO_RESOLUTION` override them).
 * - `LOOPZERO_LIVE_MUSIC=1`: one track through OpenRouter's streaming chat completions. Needs
 *   `OPENROUTER_API_KEY`. Model `google/lyria-3-clip-preview`, US$0.04 per clip on 2026-12-01
 *   (`LOOPZERO_LIVE_MUSIC_MODEL`).
 * - `LOOPZERO_LIVE_FAL=1`: one clip and one track through fal's queue, with the default models.
 *   Needs `FAL_KEY`.
 *
 * Keys are read here and never printed. The files are written through the tools to
 * `LOOPZERO_LIVE_MEDIA_OUT_DIR` (default: a fresh temporary directory) so a person can play them.
 */

import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import {
  createFalMusicGenerator,
  createFalVideoGenerator,
  createMusicGenerateTool,
  createOpenRouterMusicGenerator,
  createOpenRouterVideoGenerator,
  createVideoGenerateTool,
  type MusicGenerator,
  type VideoGenerator,
} from "../src/media-generation.js";
import { textHandler } from "./text-handler.js";

const liveVideo = process.env.LOOPZERO_LIVE_VIDEO === "1";
const liveMusic = process.env.LOOPZERO_LIVE_MUSIC === "1";
const liveFal = process.env.LOOPZERO_LIVE_FAL === "1";
const openRouterKey = (process.env.OPENROUTER_API_KEY ?? "").trim();
const falKey = (process.env.FAL_KEY ?? "").trim();
const TIMEOUT = 900_000;

let outDir: string;
beforeAll(async () => {
  const configured = process.env.LOOPZERO_LIVE_MEDIA_OUT_DIR;
  if (configured === undefined) {
    outDir = await mkdtemp(join(tmpdir(), "loopzero-live-media-"));
  } else {
    await mkdir(configured, { recursive: true });
    outDir = configured;
  }
});

/** Runs `video_generate` over a real generator and returns the saved file's first bytes. */
async function videoThroughTool(generate: VideoGenerator, input: Record<string, unknown>) {
  const tool = createVideoGenerateTool({ projectRoot: outDir, generate });
  const result = JSON.parse(await textHandler(tool)(input as { prompt: string })) as {
    ok: boolean;
    path?: string;
    mime_type?: string;
    bytes?: number;
  };
  console.log("video_generate result:", JSON.stringify(result), "under", outDir);
  return result;
}

async function musicThroughTool(generate: MusicGenerator, input: Record<string, unknown>) {
  const tool = createMusicGenerateTool({ projectRoot: outDir, generate });
  const result = JSON.parse(await textHandler(tool)(input as { prompt: string })) as {
    ok: boolean;
    path?: string;
    mime_type?: string;
    bytes?: number;
  };
  console.log("music_generate result:", JSON.stringify(result), "under", outDir);
  return result;
}

describe.skipIf(!liveVideo)("live: video through OpenRouter /videos", () => {
  it("generates_a_short_clip_and_saves_a_playable_mp4", { timeout: TIMEOUT }, async () => {
    expect(openRouterKey, "OPENROUTER_API_KEY is not set").not.toBe("");
    const generate = createOpenRouterVideoGenerator({
      apiKey: openRouterKey,
      model: process.env.LOOPZERO_LIVE_VIDEO_MODEL ?? "x-ai/grok-imagine-video",
      timeoutMs: TIMEOUT - 30_000,
    });

    const result = await videoThroughTool(generate, {
      prompt: "A red ball rolls slowly across a wooden table, soft daylight.",
      duration_seconds: Number(process.env.LOOPZERO_LIVE_VIDEO_DURATION ?? 1),
      resolution: process.env.LOOPZERO_LIVE_VIDEO_RESOLUTION ?? "480p",
      filename: "live-openrouter-video",
    });

    expect(result.ok, JSON.stringify(result)).toBe(true);
    const file = await readFile(join(outDir, result.path ?? ""));
    expect(file.subarray(4, 8).toString("latin1")).toBe("ftyp");
  });
});

describe.skipIf(!liveMusic)("live: music through OpenRouter chat completions", () => {
  it("generates_an_instrumental_clip_and_saves_a_playable_mp3", { timeout: TIMEOUT }, async () => {
    expect(openRouterKey, "OPENROUTER_API_KEY is not set").not.toBe("");
    const generate = createOpenRouterMusicGenerator({
      apiKey: openRouterKey,
      model: process.env.LOOPZERO_LIVE_MUSIC_MODEL ?? "google/lyria-3-clip-preview",
      timeoutMs: TIMEOUT - 30_000,
    });

    const result = await musicThroughTool(generate, {
      prompt: "A calm lo-fi piano loop at 80 BPM.",
      instrumental: true,
      format: "mp3",
      filename: "live-openrouter-music",
    });

    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, mime_type: "audio/mpeg" });
    const file = await readFile(join(outDir, result.path ?? ""));
    const isMp3 =
      file.subarray(0, 3).toString("latin1") === "ID3" ||
      (file[0] === 0xff && ((file[1] ?? 0) & 0xe0) === 0xe0);
    expect(isMp3).toBe(true);
  });
});

describe.skipIf(!liveFal)("live: video and music through fal's queue", () => {
  it("generates_a_clip_with_the_default_fal_video_model", { timeout: TIMEOUT }, async () => {
    expect(falKey, "FAL_KEY is not set").not.toBe("");

    const result = await videoThroughTool(createFalVideoGenerator({ apiKey: falKey }), {
      prompt: "A paper boat drifting on a pond.",
      filename: "live-fal-video",
    });

    expect(result.ok, JSON.stringify(result)).toBe(true);
  });

  it("generates_a_track_with_the_default_fal_music_model", { timeout: TIMEOUT }, async () => {
    expect(falKey, "FAL_KEY is not set").not.toBe("");

    const result = await musicThroughTool(createFalMusicGenerator({ apiKey: falKey }), {
      prompt: "Upbeat synthwave with a driving bassline.",
      filename: "live-fal-music",
    });

    expect(result.ok, JSON.stringify(result)).toBe(true);
  });
});
