/**
 * Video and music providers over fal's queue API (OC-64), the provider OpenClaw ships for both.
 *
 * A job is submitted with `POST https://queue.fal.run/<model>` and `Authorization: Key <key>`, read
 * with `GET .../requests/{id}/status` until it is `COMPLETED` (it is `IN_QUEUE` or `IN_PROGRESS`
 * before), and its output fetched from `GET .../requests/{id}`. The status, result and cancel URLs
 * use only the owner and app of the model id (`fal-ai/minimax` for `fal-ai/minimax/video-01-live`)
 * (https://fal.ai/docs/model-apis/model-endpoints/queue, read 2026-12-01). The output names a file
 * on fal's CDN, fetched without the key.
 *
 * Unlike OpenRouter, fal can cancel: when the caller aborts or the deadline passes after the submit,
 * `PUT .../requests/{id}/cancel` is sent and its answer (`OK`, `CANCELLATION_REQUESTED`,
 * `ALREADY_COMPLETED`, `NOT_FOUND`) is reported in the failure's `cancel_status`.
 *
 * Each fal model has its own input schema. The defaults below build the body for the model
 * OpenClaw defaults to; another model takes a `buildInput` of the consumer's.
 */

import { requirePositiveInteger } from "./internal/fixed-origin-client.js";
import {
  asMediaFailure,
  fetchHostedResult,
  type JobState,
  type MediaBytes,
  type MediaCallOptions,
  type MediaEndpointOptions,
  MediaGenerationFailure,
  type MediaGenerationOperation,
  operationSignal,
  pollJob,
  providerMessage,
  providerRequest,
  type ResolvedMediaEndpoint,
  readJsonObject,
  readMediaBody,
  requireModelId,
  resolveMediaEndpoint,
  sniffAudio,
  sniffVideo,
} from "./internal/media-job-http.js";
import type { MusicGenerationRequest, MusicGenerator } from "./music-generate.js";
import { validMusicLyrics } from "./openrouter-music.js";
import {
  DEFAULT_MAX_VIDEO_BYTES,
  DEFAULT_VIDEO_TIMEOUT_MS,
  openRouterVideoBody,
} from "./openrouter-video.js";
import type { VideoGenerationRequest, VideoGenerator } from "./video-generate.js";

/** fal's queue root. */
export const FAL_QUEUE_BASE_URL = "https://queue.fal.run";

/** The video model OpenClaw defaults to on fal. */
export const DEFAULT_FAL_VIDEO_MODEL = "fal-ai/minimax/video-01-live";

/** The music model OpenClaw defaults to on fal. */
export const DEFAULT_FAL_MUSIC_MODEL = "fal-ai/minimax-music/v2.6";

/** Default ceiling on a fal track: 32 MiB. */
const DEFAULT_MAX_FAL_AUDIO_BYTES = 32 * 1024 * 1024;

/** Options shared by both fal generators. */
interface FalQueueOptions<Request> extends MediaEndpointOptions {
  /** fal model id, `<owner>/<app>[/<path>]`. */
  model?: string;
  /** Queue root. Omitted ⇒ {@link FAL_QUEUE_BASE_URL}. */
  baseUrl?: string;
  /** The model's input for one request. Omitted ⇒ the body of the default model. */
  buildInput?: (request: Request) => Record<string, unknown>;
}

/** Options for {@link createFalVideoGenerator}. */
export interface FalVideoOptions extends FalQueueOptions<VideoGenerationRequest> {
  /** Largest clip read back. Omitted ⇒ 16 MiB. */
  maxVideoBytes?: number;
}

/** Options for {@link createFalMusicGenerator}. */
export interface FalMusicOptions extends FalQueueOptions<MusicGenerationRequest> {
  /** Largest track read back. Omitted ⇒ 32 MiB. */
  maxAudioBytes?: number;
}

/** fal's input for a MiniMax video model: the OpenRouter body without `model`. */
function defaultVideoInput(request: VideoGenerationRequest): Record<string, unknown> {
  const { model: _model, ...input } = openRouterVideoBody("", request);
  return input;
}

/** fal's input for MiniMax Music: prompt, lyrics or instrumental, and the encoding. */
function defaultMusicInput(request: MusicGenerationRequest): Record<string, unknown> {
  const lyrics = validMusicLyrics(request);
  return {
    prompt: request.prompt.trim(),
    ...(lyrics === "" ? {} : { lyrics }),
    ...(request.instrumental === true ? { is_instrumental: true } : {}),
    ...(lyrics === "" && request.instrumental !== true ? { lyrics_optimizer: true } : {}),
    ...(request.durationSeconds === undefined ? {} : { duration: request.durationSeconds }),
    audio_setting: { format: request.format ?? "mp3" },
  };
}

/** The URL under which a model's requests live: the queue root plus its owner and app. */
function requestsRoot(baseUrl: string, model: string, factory: string): string {
  const [owner, app] = model.split("/");
  if (owner === undefined || owner === "" || app === undefined || app === "") {
    throw new TypeError(`${factory}: model must be <owner>/<app>[/<path>], got ${model}`);
  }
  return `${baseUrl}/${owner}/${app}/requests`;
}

/** What one fal generator needs once built. */
interface FalJob {
  readonly endpoint: ResolvedMediaEndpoint;
  readonly model: string;
  readonly requests: string;
  readonly maxBytes: number;
}

/** The finished file's URL in a fal output: `video.url`, `videos[0].url`, `audio.url` or `audio_file.url`. */
function outputUrl(operation: MediaGenerationOperation, output: Record<string, unknown>): string {
  const keys = operation === "video" ? ["video", "videos"] : ["audio", "audio_file", "audios"];
  for (const key of keys) {
    const value = output[key];
    const file = (Array.isArray(value) ? value[0] : value) as { url?: unknown } | undefined;
    if (typeof file?.url === "string" && file.url !== "") return file.url;
  }
  throw new MediaGenerationFailure(operation, "invalid_response", {
    reason: "output_without_file_url",
  });
}

/** Send the cancel and return fal's answer; the cancel has its own deadline, the job's is spent. */
async function cancelJob(job: FalJob, requestId: string): Promise<string> {
  const signal = AbortSignal.timeout(job.endpoint.requestTimeoutMs);
  try {
    const response = await providerRequest(
      job.endpoint,
      {
        method: "PUT",
        url: `${job.requests}/${encodeURIComponent(requestId)}/cancel`,
        accept: "application/json",
      },
      signal,
    );
    const answer = await readJsonObject(job.endpoint.operation, response);
    return typeof answer.status === "string" ? answer.status : "unknown";
  } catch (err) {
    // The cancel's outcome is reported, not thrown: the failure that stopped the job is the one
    // the caller must see. A 400 ALREADY_COMPLETED or 404 NOT_FOUND carries fal's `{ status }`
    // body as the failure's provider message; that status is the answer.
    const failure = asMediaFailure(job.endpoint, err, signal);
    const answered = /"status"\s*:\s*"([A-Z_]+)"/.exec(String(failure.detail.provider_message));
    return answered?.[1] ?? `cancel_failed:${failure.code}`;
  }
}

/** One fal status read: `COMPLETED` finishes; one carrying `error` is `job_failed`. */
function falJobState(
  operation: MediaGenerationOperation,
  status: Record<string, unknown>,
): JobState<undefined> {
  if (typeof status.error === "string" && status.error !== "") {
    throw new MediaGenerationFailure(operation, "job_failed", {
      status: String(status.status),
      provider_message: providerMessage(status.error),
      ...(typeof status.error_type === "string" ? { error_type: status.error_type } : {}),
    });
  }
  if (status.status === "COMPLETED") return { finished: true, value: undefined };
  if (status.status === "IN_QUEUE" || status.status === "IN_PROGRESS") return { finished: false };
  throw new MediaGenerationFailure(operation, "invalid_response", {
    reason: "unknown_job_status",
    status: String(status.status),
  });
}

/** Submit, wait, fetch the output and download the file; cancel the job if the call is stopped. */
async function runFalJob(
  job: FalJob,
  input: Record<string, unknown>,
  callerSignal: AbortSignal | undefined,
): Promise<MediaBytes & { requestId: string }> {
  const { endpoint } = job;
  const { operation } = endpoint;
  const signal = operationSignal(endpoint.timeoutMs, callerSignal);
  let requestId: string | undefined;
  try {
    const submitted = await readJsonObject(
      operation,
      await providerRequest(
        endpoint,
        {
          method: "POST",
          url: `${endpoint.baseUrl}/${job.model}`,
          json: input,
          accept: "application/json",
        },
        signal,
      ),
    );
    if (typeof submitted.request_id !== "string" || submitted.request_id === "") {
      throw new MediaGenerationFailure(operation, "invalid_response", {
        reason: "submit_without_request_id",
      });
    }
    requestId = submitted.request_id;
    await pollJob(
      endpoint,
      `${job.requests}/${encodeURIComponent(requestId)}/status`,
      signal,
      (status) => falJobState(operation, status),
    );
    const output = await readJsonObject(
      operation,
      await providerRequest(
        endpoint,
        {
          method: "GET",
          url: `${job.requests}/${encodeURIComponent(requestId)}`,
          accept: "application/json",
        },
        signal,
      ),
    );
    const file = await fetchHostedResult(endpoint, outputUrl(operation, output), signal);
    const media = await readMediaBody(
      operation,
      file,
      job.maxBytes,
      operation === "video" ? "video/" : "audio/",
      operation === "video" ? sniffVideo : sniffAudio,
    );
    return { ...media, requestId };
  } catch (err) {
    const failure = asMediaFailure(endpoint, err, signal);
    if (requestId === undefined) throw failure;
    const stopped = failure.code === "aborted" || failure.code === "timeout";
    throw new MediaGenerationFailure(operation, failure.code, {
      ...failure.detail,
      job_id: requestId,
      ...(stopped ? { cancel_status: await cancelJob(job, requestId) } : {}),
    });
  }
}

function resolveJob(
  factory: string,
  operation: MediaGenerationOperation,
  opts: MediaEndpointOptions & { model?: string; baseUrl?: string },
  defaults: { model: string; timeoutMs: number; maxBytesName: string; maxBytes: number },
): FalJob {
  const endpoint = resolveMediaEndpoint(
    factory,
    operation,
    { ...opts, baseUrl: opts.baseUrl ?? FAL_QUEUE_BASE_URL, authScheme: "Key" },
    defaults.timeoutMs,
  );
  const model = requireModelId(factory, opts.model ?? defaults.model);
  return {
    endpoint,
    model,
    requests: requestsRoot(endpoint.baseUrl, model, factory),
    maxBytes: requirePositiveInteger(factory, defaults.maxBytesName, defaults.maxBytes),
  };
}

/**
 * Build a video generator over fal's queue. Rejects with a {@link MediaGenerationFailure}
 * (`operation: "video"`); a failure after the submit carries `job_id`, and one caused by the
 * caller's abort or the deadline also carries `cancel_status`.
 */
export function createFalVideoGenerator(opts: FalVideoOptions): VideoGenerator {
  const job = resolveJob("createFalVideoGenerator", "video", opts, {
    model: DEFAULT_FAL_VIDEO_MODEL,
    timeoutMs: DEFAULT_VIDEO_TIMEOUT_MS,
    maxBytesName: "maxVideoBytes",
    maxBytes: opts.maxVideoBytes ?? DEFAULT_MAX_VIDEO_BYTES,
  });
  const buildInput = opts.buildInput ?? defaultVideoInput;
  return async (request, options: MediaCallOptions = {}) => {
    const made = await runFalJob(job, buildInput(request), options.signal);
    return { video: made.bytes, mimeType: made.mimeType, jobId: made.requestId, model: job.model };
  };
}

/**
 * Build a music generator over fal's queue. Rejects with a {@link MediaGenerationFailure}
 * (`operation: "music"`), with `job_id` and `cancel_status` as for video.
 */
export function createFalMusicGenerator(opts: FalMusicOptions): MusicGenerator {
  const job = resolveJob("createFalMusicGenerator", "music", opts, {
    model: DEFAULT_FAL_MUSIC_MODEL,
    timeoutMs: 300_000,
    maxBytesName: "maxAudioBytes",
    maxBytes: opts.maxAudioBytes ?? DEFAULT_MAX_FAL_AUDIO_BYTES,
  });
  const buildInput = opts.buildInput ?? defaultMusicInput;
  return async (request, options: MediaCallOptions = {}) => {
    const made = await runFalJob(job, buildInput(request), options.signal);
    return { audio: made.bytes, mimeType: made.mimeType, model: job.model };
  };
}
