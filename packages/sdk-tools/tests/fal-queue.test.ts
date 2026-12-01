import { describe, expect, it } from "vitest";

import {
  createFalMusicGenerator,
  createFalVideoGenerator,
  MediaGenerationFailure,
} from "../src/media-generation.js";
import { bytes, hang, json, MP4_HEAD, recorded, scriptedProvider } from "./media-fake-provider.js";

const QUEUE = "https://queue.fal.test";
const CDN = "https://v3.fal.media/files/clip.mp4";

function video(provider: ReturnType<typeof scriptedProvider>, extra: object = {}) {
  return createFalVideoGenerator({
    apiKey: "fal-test",
    baseUrl: QUEUE,
    pollIntervalMs: 1,
    fetchImpl: provider.fetchImpl,
    ...extra,
  });
}

async function failureOf(promise: Promise<unknown>): Promise<MediaGenerationFailure> {
  const err = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(MediaGenerationFailure);
  return err as MediaGenerationFailure;
}

const submitted = json({ request_id: "req-1", status: "IN_QUEUE" });

describe("createFalVideoGenerator", () => {
  it("polls_and_fetches_under_owner_and_app_then_downloads_from_the_cdn", async () => {
    const provider = scriptedProvider(
      submitted,
      json({ status: "IN_PROGRESS" }),
      json({ status: "COMPLETED" }),
      json({ video: { url: CDN } }),
      bytes(MP4_HEAD, "video/mp4"),
    );

    const clip = await video(provider)({ prompt: "a fox" });

    expect(clip).toMatchObject({
      mimeType: "video/mp4",
      jobId: "req-1",
      model: "fal-ai/minimax/video-01-live",
    });
    expect(provider.requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      `POST ${QUEUE}/fal-ai/minimax/video-01-live`,
      `GET ${QUEUE}/fal-ai/minimax/requests/req-1/status`,
      `GET ${QUEUE}/fal-ai/minimax/requests/req-1/status`,
      `GET ${QUEUE}/fal-ai/minimax/requests/req-1`,
      `GET ${CDN}`,
    ]);
  });

  it("sends_the_key_with_the_key_scheme_to_the_queue_and_never_to_the_cdn", async () => {
    const provider = scriptedProvider(
      submitted,
      json({ status: "COMPLETED" }),
      json({ video: { url: CDN } }),
      bytes(MP4_HEAD, "video/mp4"),
    );

    await video(provider)({ prompt: "a fox" });

    expect(
      provider.requests.slice(0, 3).every((r) => r.headers.authorization === "Key fal-test"),
    ).toBe(true);
    expect(provider.requests[3]?.headers.authorization).toBeUndefined();
  });

  it("uses_the_consumer_build_input_for_another_model", async () => {
    const provider = scriptedProvider(
      submitted,
      json({ status: "COMPLETED" }),
      json({ videos: [{ url: CDN }] }),
      bytes(MP4_HEAD, "video/mp4"),
    );

    await video(provider, {
      model: "fal-ai/kling-video/v2/master/text-to-video",
      buildInput: (request: { prompt: string }) => ({ prompt: request.prompt, cfg_scale: 0.5 }),
    })({ prompt: "rain" });

    expect(provider.requests[0]?.body).toEqual({ prompt: "rain", cfg_scale: 0.5 });
    expect(provider.requests[1]?.url).toBe(`${QUEUE}/fal-ai/kling-video/requests/req-1/status`);
  });

  it("cancels_the_queued_job_when_the_caller_aborts_and_reports_fal_answer", async () => {
    const controller = new AbortController();
    const provider = scriptedProvider(
      submitted,
      (request, init) => {
        controller.abort();
        return hang(request, init);
      },
      json({ status: "OK" }),
    );

    const failure = await failureOf(
      video(provider)({ prompt: "x" }, { signal: controller.signal }),
    );

    expect(failure.code).toBe("aborted");
    expect(failure.detail).toMatchObject({ job_id: "req-1", cancel_status: "OK" });
    expect(provider.requests[2]).toMatchObject({
      method: "PUT",
      url: `${QUEUE}/fal-ai/minimax/requests/req-1/cancel`,
    });
  });

  it("reports_already_completed_when_the_cancel_arrives_too_late", async () => {
    const controller = new AbortController();
    const provider = scriptedProvider(
      submitted,
      (request, init) => {
        controller.abort();
        return hang(request, init);
      },
      json({ status: "ALREADY_COMPLETED" }, 400),
    );

    const failure = await failureOf(
      video(provider)({ prompt: "x" }, { signal: controller.signal }),
    );

    expect(failure.detail.cancel_status).toBe("ALREADY_COMPLETED");
  });

  it("cancels_the_job_when_the_deadline_passes", async () => {
    const provider = scriptedProvider(
      submitted,
      hang,
      json({ status: "CANCELLATION_REQUESTED" }, 202),
    );

    const failure = await failureOf(video(provider, { timeoutMs: 30 })({ prompt: "x" }));

    expect(failure.code).toBe("timeout");
    expect(failure.detail.cancel_status).toBe("CANCELLATION_REQUESTED");
  });

  it("maps_the_recorded_401_to_unauthorized_with_fal_detail_message", async () => {
    const provider = scriptedProvider(recorded("fal-video-wrong-key", 401));

    const failure = await failureOf(video(provider)({ prompt: "x" }));

    expect(failure.code).toBe("unauthorized");
    expect(failure.detail.provider_message).toBe(
      'Cannot access application "fal-ai/minimax". Authentication is required to access this application.',
    );
  });

  it("reports_a_status_carrying_an_error_as_job_failed", async () => {
    const provider = scriptedProvider(
      submitted,
      json({ status: "COMPLETED", error: "NSFW content", error_type: "content_policy_violation" }),
    );

    const failure = await failureOf(video(provider)({ prompt: "x" }));

    expect(failure.code).toBe("job_failed");
    expect(failure.detail).toMatchObject({
      error_type: "content_policy_violation",
      job_id: "req-1",
    });
  });

  it("refuses_a_result_url_on_a_private_host_without_fetching_it", async () => {
    const provider = scriptedProvider(
      submitted,
      json({ status: "COMPLETED" }),
      json({ video: { url: "https://169.254.169.254/latest/meta-data" } }),
    );

    const failure = await failureOf(video(provider)({ prompt: "x" }));

    expect(failure.detail.reason).toBe("result_url_not_public_https");
    expect(provider.requests).toHaveLength(3);
  });

  it("refuses_a_cdn_redirect_to_a_private_host", async () => {
    const provider = scriptedProvider(
      submitted,
      json({ status: "COMPLETED" }),
      json({ video: { url: CDN } }),
      () => new Response(null, { status: 302, headers: { location: "https://127.0.0.1/x" } }),
    );

    const failure = await failureOf(video(provider)({ prompt: "x" }));

    expect(failure.detail.reason).toBe("result_url_not_public_https");
  });

  it("throws_at_build_time_on_a_model_without_owner_and_app", () => {
    expect(() => createFalVideoGenerator({ apiKey: "k", model: "minimax" })).toThrow(
      "createFalVideoGenerator: model must be <owner>/<app>[/<path>], got minimax",
    );
  });
});

describe("createFalMusicGenerator", () => {
  it("builds_the_minimax_music_input_and_returns_the_cdn_track", async () => {
    const provider = scriptedProvider(
      submitted,
      json({ status: "COMPLETED" }),
      json({ audio: { url: "https://v3.fal.media/files/song.mp3" } }),
      bytes(new Uint8Array([0x49, 0x44, 0x33, 1]), "audio/mpeg"),
    );

    const made = await createFalMusicGenerator({
      apiKey: "fal-test",
      baseUrl: QUEUE,
      pollIntervalMs: 1,
      fetchImpl: provider.fetchImpl,
    })({ prompt: "  synthwave  ", lyrics: "neon nights" });

    expect(made).toMatchObject({ mimeType: "audio/mpeg", model: "fal-ai/minimax-music/v2.6" });
    expect(provider.requests[0]).toMatchObject({
      url: `${QUEUE}/fal-ai/minimax-music/v2.6`,
      body: { prompt: "synthwave", lyrics: "neon nights", audio_setting: { format: "mp3" } },
    });
  });

  it("maps_the_recorded_401_of_the_music_app_to_unauthorized", async () => {
    const provider = scriptedProvider(recorded("fal-music-wrong-key", 401));

    const failure = await failureOf(
      createFalMusicGenerator({ apiKey: "k", baseUrl: QUEUE, fetchImpl: provider.fetchImpl })({
        prompt: "x",
      }),
    );

    expect(failure.operation).toBe("music");
    expect(failure.code).toBe("unauthorized");
  });
});
