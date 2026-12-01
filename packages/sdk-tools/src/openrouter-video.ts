/**
 * A video provider for `video_generate` (OC-64): OpenRouter's asynchronous video API.
 *
 * One generation is a job: `POST /videos` answers `202` with `{ id, polling_url, status }`, then
 * `GET /videos/{id}` is read every `pollIntervalMs` until the status is terminal, and the finished
 * clip is fetched from `GET /videos/{id}/content?index=0`. The status values are `pending`,
 * `in_progress`, `completed`, `failed`, `cancelled` and `expired`
 * (https://openrouter.ai/docs/guides/overview/multimodal/video-generation, read 2026-12-01). One key
 * reaches every model OpenRouter lists at `GET /videos/models`: Google Veo, ByteDance Seedance,
 * MiniMax Hailuo, xAI Grok Imagine, Runway, Alibaba Wan and others.
 *
 * The status and download requests are built from `baseUrl` and the job id, never from a URL the
 * provider returned, so the key cannot be sent anywhere else. OpenRouter documents no endpoint that
 * cancels a job: a cancelled or timed-out call stops polling and rejects, and the job the provider
 * already accepted runs to its end (and is billed) on OpenRouter's side.
 */

import { requirePositiveInteger } from "./internal/fixed-origin-client.js";
import {
  asMediaFailure,
  type JobState,
  type MediaCallOptions,
  type MediaEndpointOptions,
  MediaGenerationFailure,
  operationSignal,
  pollJob,
  providerRequest,
  type ResolvedMediaEndpoint,
  readJsonObject,
  readMediaBody,
  requireModelId,
  resolveMediaEndpoint,
  sniffVideo,
} from "./internal/media-job-http.js";
import type { VideoGenerationRequest, VideoGenerator } from "./video-generate.js";

/** OpenRouter's API root. */
export const OPENROUTER_MEDIA_BASE_URL = "https://openrouter.ai/api/v1";

/** Default ceiling on the clip read back: 16 MiB, the media limit OpenClaw applies to video. */
export const DEFAULT_MAX_VIDEO_BYTES = 16 * 1024 * 1024;

/** Default deadline of a whole video job: 10 minutes. */
export const DEFAULT_VIDEO_TIMEOUT_MS = 600_000;

/** Options for {@link createOpenRouterVideoGenerator}. */
export interface OpenRouterVideoOptions extends MediaEndpointOptions {
  /** Video model, such as `google/veo-3.1-fast` or `x-ai/grok-imagine-video`. */
  model: string;
  /** API root. Omitted ⇒ {@link OPENROUTER_MEDIA_BASE_URL}. */
  baseUrl?: string;
  /** Largest clip read back. Omitted ⇒ {@link DEFAULT_MAX_VIDEO_BYTES}. */
  maxVideoBytes?: number;
}

/** The body this backend posts to `/videos`, as OpenRouter documents it. */
export interface OpenRouterVideoRequestBody {
  model: string;
  prompt: string;
  duration?: number;
  resolution?: string;
  aspect_ratio?: string;
  generate_audio?: boolean;
}

const PENDING_STATUSES = new Set(["pending", "queued", "in_progress", "processing", "running"]);
const FAILED_STATUSES = new Set(["failed", "cancelled", "expired"]);

/** The request body for one generation; a duration that is not a positive integer is refused. */
export function openRouterVideoBody(
  model: string,
  request: VideoGenerationRequest,
): OpenRouterVideoRequestBody {
  if (typeof request.prompt !== "string" || request.prompt.trim() === "") {
    throw new MediaGenerationFailure("video", "invalid_request", { reason: "empty_prompt" });
  }
  const { durationSeconds } = request;
  if (
    durationSeconds !== undefined &&
    (!Number.isSafeInteger(durationSeconds) || durationSeconds <= 0)
  ) {
    throw new MediaGenerationFailure("video", "invalid_request", {
      reason: "duration_not_a_positive_integer",
      duration_seconds: durationSeconds,
    });
  }
  return {
    model,
    prompt: request.prompt,
    ...(durationSeconds === undefined ? {} : { duration: durationSeconds }),
    ...(request.resolution === undefined ? {} : { resolution: request.resolution.toLowerCase() }),
    ...(request.aspectRatio === undefined ? {} : { aspect_ratio: request.aspectRatio }),
    ...(request.audio === undefined ? {} : { generate_audio: request.audio }),
  };
}

/**
 * Build a video generator over OpenRouter's `/videos` job API.
 *
 * Throws at build time on a missing key or model, a base URL that is not http(s), or a limit that
 * is not a positive integer. Each call rejects with a {@link MediaGenerationFailure}
 * (`operation: "video"`): an HTTP error (`unauthorized`, `payment_required`, `invalid_request`
 * with the provider's message, ...), `job_failed` with the terminal status, `timeout` past
 * `timeoutMs`, `aborted` when the caller's signal fires, `too_large` past `maxVideoBytes`,
 * `unsupported_media_type` or `empty_media`. Every failure after the submit carries `job_id`.
 */
export function createOpenRouterVideoGenerator(opts: OpenRouterVideoOptions): VideoGenerator {
  const factory = "createOpenRouterVideoGenerator";
  const endpoint = resolveMediaEndpoint(
    factory,
    "video",
    { ...opts, baseUrl: opts.baseUrl ?? OPENROUTER_MEDIA_BASE_URL, authScheme: "Bearer" },
    DEFAULT_VIDEO_TIMEOUT_MS,
  );
  const model = requireModelId(factory, opts.model);
  const maxVideoBytes = requirePositiveInteger(
    factory,
    "maxVideoBytes",
    opts.maxVideoBytes ?? DEFAULT_MAX_VIDEO_BYTES,
  );

  return async (request, options: MediaCallOptions = {}) => {
    const body = openRouterVideoBody(model, request);
    const signal = operationSignal(endpoint.timeoutMs, options.signal);
    let jobId: string | undefined;
    try {
      const submittedId = await submitJob(endpoint, body, signal);
      jobId = submittedId;
      const finalModel = await pollJob(
        endpoint,
        `${endpoint.baseUrl}/videos/${encodeURIComponent(submittedId)}`,
        signal,
        (job) => openRouterJobState(job, submittedId),
      );
      const content = await providerRequest(
        endpoint,
        {
          method: "GET",
          url: `${endpoint.baseUrl}/videos/${encodeURIComponent(jobId)}/content?index=0`,
          accept: "video/*",
        },
        signal,
      );
      const media = await readMediaBody("video", content, maxVideoBytes, "video/", sniffVideo);
      return { video: media.bytes, mimeType: media.mimeType, jobId, model: finalModel ?? model };
    } catch (err) {
      throw withJobId(asMediaFailure(endpoint, err, signal), jobId);
    }
  };
}

/** A failure with the job id added, so a caller can find the job on the provider's side. */
function withJobId(failure: MediaGenerationFailure, jobId: string | undefined) {
  if (jobId === undefined || "job_id" in failure.detail) return failure;
  return new MediaGenerationFailure(failure.operation, failure.code, {
    ...failure.detail,
    job_id: jobId,
  });
}

async function submitJob(
  endpoint: ResolvedMediaEndpoint,
  body: OpenRouterVideoRequestBody,
  signal: AbortSignal,
): Promise<string> {
  const response = await providerRequest(
    endpoint,
    { method: "POST", url: `${endpoint.baseUrl}/videos`, json: body, accept: "application/json" },
    signal,
  );
  const submitted = await readJsonObject("video", response);
  if (typeof submitted.id !== "string" || submitted.id === "") {
    throw new MediaGenerationFailure("video", "invalid_response", { reason: "submit_without_id" });
  }
  return submitted.id;
}

/**
 * One status read: `completed` finishes with the model the provider reports, when it reports one.
 * A failed, cancelled or expired job is `job_failed` with the provider's error text.
 */
function openRouterJobState(
  job: Record<string, unknown>,
  jobId: string,
): JobState<string | undefined> {
  const status = typeof job.status === "string" ? job.status : "";
  if (status === "completed") {
    return { finished: true, value: typeof job.model === "string" ? job.model : undefined };
  }
  if (PENDING_STATUSES.has(status)) return { finished: false };
  if (FAILED_STATUSES.has(status)) {
    throw new MediaGenerationFailure("video", "job_failed", {
      status,
      job_id: jobId,
      ...(typeof job.error === "string" ? { provider_message: job.error.slice(0, 300) } : {}),
    });
  }
  throw new MediaGenerationFailure("video", "invalid_response", {
    reason: "unknown_job_status",
    status,
    job_id: jobId,
  });
}
