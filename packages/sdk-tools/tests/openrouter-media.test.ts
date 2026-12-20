import { describe, expect, it } from "vitest";

import {
  createOpenRouterMusicGenerator,
  createOpenRouterVideoGenerator,
  MediaGenerationFailure,
} from "../src/media-generation.js";
import {
  bytes,
  hang,
  json,
  MP4_HEAD,
  type Reply,
  recorded,
  scriptedProvider,
} from "./media-fake-provider.js";

const BASE = "https://openrouter.test/api/v1";

function video(provider: ReturnType<typeof scriptedProvider>, extra: object = {}) {
  return createOpenRouterVideoGenerator({
    apiKey: "sk-test",
    baseUrl: BASE,
    model: "google/veo-3.1-fast",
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

const submitted = json(
  { id: "job-1", polling_url: `${BASE}/videos/job-1`, status: "pending" },
  202,
);

describe("createOpenRouterVideoGenerator", () => {
  it("submits_the_job_then_polls_until_completed_then_downloads_the_clip", async () => {
    const provider = scriptedProvider(
      submitted,
      json({ id: "job-1", status: "in_progress" }),
      json({ id: "job-1", status: "completed", model: "google/veo-3.1-fast" }),
      bytes(MP4_HEAD, "video/mp4"),
    );

    const clip = await video(provider)({ prompt: "a red ball rolls", durationSeconds: 4 });

    expect(clip).toEqual({
      video: MP4_HEAD,
      mimeType: "video/mp4",
      jobId: "job-1",
      model: "google/veo-3.1-fast",
    });
    expect(provider.requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      `POST ${BASE}/videos`,
      `GET ${BASE}/videos/job-1`,
      `GET ${BASE}/videos/job-1`,
      `GET ${BASE}/videos/job-1/content?index=0`,
    ]);
  });

  it("posts_the_documented_body_with_the_hints_in_openrouter_field_names", async () => {
    const provider = scriptedProvider(
      submitted,
      json({ status: "completed" }),
      bytes(MP4_HEAD, "video/mp4"),
    );

    await video(provider)({
      prompt: "waves",
      durationSeconds: 6,
      resolution: "720P",
      aspectRatio: "9:16",
      audio: false,
    });

    expect(provider.requests[0]?.body).toEqual({
      model: "google/veo-3.1-fast",
      prompt: "waves",
      duration: 6,
      resolution: "720p",
      aspect_ratio: "9:16",
      generate_audio: false,
    });
  });

  it("sends_the_key_only_as_a_bearer_authorization_header", async () => {
    const provider = scriptedProvider(
      submitted,
      json({ status: "completed" }),
      bytes(MP4_HEAD, "video/mp4"),
    );

    await video(provider)({ prompt: "x" });

    for (const request of provider.requests) {
      expect(request.headers.authorization).toBe("Bearer sk-test");
      expect(request.url).not.toContain("sk-test");
    }
  });

  it("polls_the_url_built_from_base_url_even_when_the_provider_returns_another_polling_url", async () => {
    const provider = scriptedProvider(
      json({ id: "job-1", polling_url: "https://elsewhere.test/steal", status: "pending" }, 202),
      json({ status: "completed" }),
      bytes(MP4_HEAD, "video/mp4"),
    );

    await video(provider)({ prompt: "x" });

    expect(provider.requests.some((r) => r.url.includes("elsewhere.test"))).toBe(false);
  });

  it("labels_an_octet_stream_clip_by_its_mp4_signature", async () => {
    const provider = scriptedProvider(
      submitted,
      json({ status: "completed" }),
      bytes(MP4_HEAD, "application/octet-stream"),
    );

    const clip = await video(provider)({ prompt: "x" });

    expect(clip.mimeType).toBe("video/mp4");
  });

  it("maps_the_recorded_401_to_unauthorized_with_the_provider_message", async () => {
    const provider = scriptedProvider(recorded("openrouter-video-wrong-key", 401));

    const failure = await failureOf(video(provider)({ prompt: "x" }));

    expect(failure.code).toBe("unauthorized");
    expect(failure.detail).toEqual({
      status: 401,
      provider_code: 401,
      provider_message: "Missing Authentication header",
    });
  });

  it("maps_the_recorded_400_for_an_unsupported_duration_to_invalid_request", async () => {
    const provider = scriptedProvider(recorded("openrouter-video-bad-duration", 400));

    const failure = await failureOf(video(provider)({ prompt: "x", durationSeconds: 3 }));

    expect(failure.code).toBe("invalid_request");
    expect(failure.detail.provider_message).toBe(
      "Duration 3s is not supported for this model. Supported durations: 4, 6, 8s",
    );
  });

  it("maps_the_recorded_404_of_an_unknown_job_to_not_found_with_the_job_id", async () => {
    const provider = scriptedProvider(submitted, recorded("openrouter-video-unknown-job", 404));

    const failure = await failureOf(video(provider)({ prompt: "x" }));

    expect(failure.code).toBe("not_found");
    expect(failure.detail.job_id).toBe("job-1");
  });

  it("reports_a_failed_job_as_job_failed_with_the_status_and_error", async () => {
    const provider = scriptedProvider(
      submitted,
      json({ status: "failed", error: "content policy" }),
    );

    const failure = await failureOf(video(provider)({ prompt: "x" }));

    expect(failure.code).toBe("job_failed");
    expect(failure.detail).toEqual({
      status: "failed",
      job_id: "job-1",
      provider_message: "content policy",
    });
  });

  it("refuses_an_unknown_job_status_as_invalid_response", async () => {
    const provider = scriptedProvider(submitted, json({ status: "weird" }));

    const failure = await failureOf(video(provider)({ prompt: "x" }));

    expect(failure.code).toBe("invalid_response");
    expect(failure.detail.reason).toBe("unknown_job_status");
  });

  it("stops_polling_with_timeout_once_the_job_deadline_passes", async () => {
    const pending: Reply[] = Array.from({ length: 500 }, () => json({ status: "pending" }));
    const provider = scriptedProvider(submitted, ...pending);

    const failure = await failureOf(
      video(provider, { timeoutMs: 50, pollIntervalMs: 5 })({ prompt: "x" }),
    );

    expect(failure.code).toBe("timeout");
    expect(failure.detail).toMatchObject({ timeout_ms: 50, job_id: "job-1" });
  });

  it("rejects_with_aborted_when_the_caller_cancels_while_polling", async () => {
    const controller = new AbortController();
    const provider = scriptedProvider(submitted, (_request, init) => {
      controller.abort();
      return hang(_request, init);
    });

    const failure = await failureOf(
      video(provider)({ prompt: "x" }, { signal: controller.signal }),
    );

    expect(failure.code).toBe("aborted");
    expect(failure.detail.job_id).toBe("job-1");
  });

  it("refuses_a_clip_over_max_video_bytes_as_too_large", async () => {
    const provider = scriptedProvider(
      submitted,
      json({ status: "completed" }),
      bytes(new Uint8Array(20), "video/mp4"),
    );

    const failure = await failureOf(video(provider, { maxVideoBytes: 10 })({ prompt: "x" }));

    expect(failure.code).toBe("too_large");
    expect(failure.detail.max_bytes).toBe(10);
  });

  it("refuses_a_download_that_is_not_video_as_unsupported_media_type", async () => {
    const provider = scriptedProvider(
      submitted,
      json({ status: "completed" }),
      json({ oops: true }),
    );

    const failure = await failureOf(video(provider)({ prompt: "x" }));

    expect(failure.code).toBe("unsupported_media_type");
  });

  it("refuses_a_redirect_without_following_it", async () => {
    const provider = scriptedProvider(
      () => new Response(null, { status: 302, headers: { location: "https://evil.test/" } }),
    );

    const failure = await failureOf(video(provider)({ prompt: "x" }));

    expect(failure.code).toBe("redirect_blocked");
    expect(provider.requests).toHaveLength(1);
  });

  it("refuses_a_duration_that_is_not_a_positive_integer_before_any_request", async () => {
    const provider = scriptedProvider();

    const failure = await failureOf(video(provider)({ prompt: "x", durationSeconds: 2.5 }));

    expect(failure.code).toBe("invalid_request");
    expect(provider.requests).toHaveLength(0);
  });

  it("throws_at_build_time_on_a_key_with_a_newline", () => {
    expect(() => createOpenRouterVideoGenerator({ apiKey: "sk\nx-evil: 1", model: "m" })).toThrow(
      "token must be non-blank and free of control characters",
    );
  });

  it("throws_at_build_time_on_a_model_id_with_whitespace", () => {
    expect(() => createOpenRouterVideoGenerator({ apiKey: "k", model: "google/veo 3" })).toThrow(
      "createOpenRouterVideoGenerator: model must be a model id without whitespace, got google/veo 3",
    );
  });

  it("throws_at_build_time_without_an_api_key", () => {
    expect(() => createOpenRouterVideoGenerator({ apiKey: " ", model: "m" })).toThrow(
      "createOpenRouterVideoGenerator: token must be non-blank and free of control characters",
    );
  });
});

/** A server-sent event stream whose chunks cut lines and base64 quartets at arbitrary places. */
function sse(events: unknown[], chunkSize = 7): Reply {
  const text = `${events.map((e) => `data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`).join("")}`;
  return () => {
    const encoded = new TextEncoder().encode(text);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < encoded.length; i += chunkSize)
          controller.enqueue(encoded.slice(i, i + chunkSize));
        controller.close();
      },
    });
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
}

const audioDelta = (data: string, transcript?: string) => ({
  choices: [{ delta: { audio: { data, ...(transcript === undefined ? {} : { transcript }) } } }],
});

function music(provider: ReturnType<typeof scriptedProvider>, extra: object = {}) {
  return createOpenRouterMusicGenerator({
    apiKey: "sk-test",
    baseUrl: BASE,
    fetchImpl: provider.fetchImpl,
    ...extra,
  });
}

describe("createOpenRouterMusicGenerator", () => {
  it("decodes_base64_audio_split_across_events_at_non_quartet_boundaries", async () => {
    const track = Buffer.from("ID3 a whole little song");
    const b64 = track.toString("base64");
    const provider = scriptedProvider(
      sse([
        audioDelta(b64.slice(0, 5)),
        audioDelta(b64.slice(5, 11)),
        audioDelta(b64.slice(11)),
        "[DONE]",
      ]),
    );

    const made = await music(provider)({ prompt: "lofi" });

    expect(Buffer.from(made.audio).toString()).toBe("ID3 a whole little song");
    expect(made.mimeType).toBe("audio/mpeg");
  });

  it("returns_the_streamed_transcript_as_lyrics", async () => {
    const provider = scriptedProvider(
      sse([audioDelta("AAAA", "la la "), audioDelta("", "la"), "[DONE]"]),
    );

    const made = await music(provider)({ prompt: "song" });

    expect(made.lyrics).toBe("la la la");
  });

  it("posts_a_streaming_chat_completion_with_audio_modality_and_format", async () => {
    const provider = scriptedProvider(sse([audioDelta("AAAA"), "[DONE]"]));

    await music(provider)({
      prompt: "jazz",
      format: "wav",
      instrumental: true,
      durationSeconds: 30,
    });

    expect(provider.requests[0]?.url).toBe(`${BASE}/chat/completions`);
    expect(provider.requests[0]?.body).toEqual({
      model: "google/lyria-3-clip-preview",
      messages: [
        {
          role: "user",
          content:
            "jazz\n\nInstrumental only: no vocals and no spoken words.\n\nLength: about 30 seconds.",
        },
      ],
      modalities: ["text", "audio"],
      audio: { format: "wav" },
      stream: true,
    });
  });

  it("reports_an_error_event_in_the_stream_as_job_failed", async () => {
    const provider = scriptedProvider(sse([{ error: { message: "quota", code: 429 } }]));

    const failure = await failureOf(music(provider)({ prompt: "x" }));

    expect(failure.code).toBe("job_failed");
    expect(failure.detail.provider_message).toBe("quota");
  });

  it("refuses_a_stream_that_ends_before_done_as_invalid_response", async () => {
    const provider = scriptedProvider(sse([audioDelta("AAAA")]));

    const failure = await failureOf(music(provider)({ prompt: "x" }));

    expect(failure.detail.reason).toBe("stream_ended_before_done");
  });

  it("refuses_audio_past_max_audio_bytes_as_too_large", async () => {
    const provider = scriptedProvider(
      sse([audioDelta(Buffer.alloc(30).toString("base64")), "[DONE]"]),
    );

    const failure = await failureOf(music(provider, { maxAudioBytes: 20 })({ prompt: "x" }));

    expect(failure.code).toBe("too_large");
  });

  it("refuses_a_stream_with_no_audio_as_empty_media", async () => {
    const provider = scriptedProvider(sse([{ choices: [{ delta: { content: "hi" } }] }, "[DONE]"]));

    const failure = await failureOf(music(provider)({ prompt: "x" }));

    expect(failure.code).toBe("empty_media");
  });

  it("refuses_lyrics_with_instrumental_before_any_request", async () => {
    const provider = scriptedProvider();

    const failure = await failureOf(
      music(provider)({ prompt: "x", lyrics: "words", instrumental: true }),
    );

    expect(failure.detail.reason).toBe("lyrics_with_instrumental");
    expect(provider.requests).toHaveLength(0);
  });

  it("rejects_with_aborted_when_the_caller_cancels_the_stream", async () => {
    const controller = new AbortController();
    const provider = scriptedProvider((request, init) => {
      controller.abort();
      return hang(request, init);
    });

    const failure = await failureOf(
      music(provider)({ prompt: "x" }, { signal: controller.signal }),
    );

    expect(failure.code).toBe("aborted");
  });
});
