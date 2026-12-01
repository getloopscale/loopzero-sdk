/**
 * A speech provider for `text_to_speech` (OC-102): any OpenAI-compatible `POST /audio/speech`.
 *
 * The same request shape is served by OpenAI (`https://api.openai.com/v1`) and by OpenRouter
 * (`https://openrouter.ai/api/v1`), which routes it to many speech models (Kokoro, Voxtral,
 * Gemini TTS, ElevenLabs, Fish Audio, Deepgram Aura and others) with one key. OpenRouter documents
 * the endpoint as "compatible with the OpenAI Audio Speech API", with `model`, `input`, `voice`,
 * `response_format` (`mp3`, `pcm` or `wav`) and `speed`, and answers the raw audio bytes with
 * `Content-Type: audio/mpeg` for mp3 (https://openrouter.ai/docs/guides/overview/multimodal/tts,
 * read 2026-12-01). Which voices and formats a model takes varies; OpenRouter lists them at
 * `GET /api/v1/audio/speech/models`.
 *
 * The returned function is a {@link TextToSpeechCallback}, so it plugs straight into
 * `createTextToSpeechTool({ synthesize })`, and an app can also call it directly to answer a voice
 * note with speech. A failure rejects with a {@link VoiceProviderFailure} (`operation: "speech"`).
 */

import {
  bareMediaType,
  callSignal,
  postVoiceRequest,
  readBoundedBytes,
  requireNonEmpty,
  resolveEndpoint,
  transportFailure,
  type VoiceEndpointOptions,
  VoiceProviderFailure,
} from "./internal/audio-api.js";
import { requirePositiveInteger } from "./internal/fixed-origin-client.js";
import type { SynthesizedAudio, TextToSpeechCallback } from "./text-to-speech.js";

/** The encodings this backend asks for: every one `text_to_speech` can save under an extension. */
export type SpeechResponseFormat = "mp3" | "wav" | "opus" | "aac" | "flac";

/** The media type each format is labelled with when the provider sends no usable `Content-Type`. */
const FORMAT_MEDIA_TYPES: Readonly<Record<SpeechResponseFormat, string>> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  opus: "audio/opus",
  aac: "audio/aac",
  flac: "audio/flac",
};

/** Default ceiling on the audio read back: 10 MiB, the `text_to_speech` tool's own default. */
export const DEFAULT_MAX_SPEECH_BYTES = 10 * 1024 * 1024;

/** Options for {@link createOpenAiCompatibleSpeechSynthesizer}. */
export interface OpenAiCompatibleSpeechOptions extends VoiceEndpointOptions {
  /** Speech model, such as `gpt-4o-mini-tts` on OpenAI or `hexgrad/kokoro-82m` on OpenRouter. */
  model: string;
  /** Voice id the model knows, such as `alloy` or `af_alloy`. */
  voice: string;
  /** Encoding asked for. Omitted ⇒ `mp3`, the one every listed provider serves. */
  responseFormat?: SpeechResponseFormat;
  /** Playback speed multiplier; sent only when set, since some models refuse a non-default one. */
  speed?: number;
  /** Delivery instructions (tone, pace), for the models that take them. Sent only when set. */
  instructions?: string;
  /** Largest clip read back. Omitted ⇒ {@link DEFAULT_MAX_SPEECH_BYTES}. */
  maxAudioBytes?: number;
}

/** Options of one synthesis call. */
export interface SpeechCallOptions {
  /** Cancels the call; the rejection is `aborted`. */
  signal?: AbortSignal;
}

/** A synthesizer: a {@link TextToSpeechCallback} that also takes a per-call signal. */
export type SpeechSynthesizer = TextToSpeechCallback &
  ((text: string, options?: SpeechCallOptions) => Promise<SynthesizedAudio>);

/** The body this backend posts, as OpenAI and OpenRouter document it. */
export interface SpeechRequestBody {
  model: string;
  input: string;
  voice: string;
  response_format: SpeechResponseFormat;
  speed?: number;
  instructions?: string;
}

/**
 * Build a speech synthesizer over an OpenAI-compatible `/audio/speech` endpoint.
 *
 * Throws at build time on a missing key, model or voice, a base URL that is not http(s), or a
 * limit that is not a positive integer. Each call rejects with a {@link VoiceProviderFailure} on
 * an HTTP error (`unauthorized`, `payment_required`, `rate_limited`, `invalid_request`, ...), a
 * redirect, the deadline, a body over `maxAudioBytes`, a body that is JSON instead of audio
 * (`invalid_response`) or an empty one (`empty_audio`).
 */
export function createOpenAiCompatibleSpeechSynthesizer(
  opts: OpenAiCompatibleSpeechOptions,
): SpeechSynthesizer {
  const factory = "createOpenAiCompatibleSpeechSynthesizer";
  const endpoint = resolveEndpoint(factory, opts);
  const model = requireNonEmpty(factory, "model", opts.model);
  const voice = requireNonEmpty(factory, "voice", opts.voice);
  const responseFormat = opts.responseFormat ?? "mp3";
  if (!(responseFormat in FORMAT_MEDIA_TYPES)) {
    throw new TypeError(`${factory}: responseFormat ${String(responseFormat)} is not supported`);
  }
  const maxAudioBytes = requirePositiveInteger(
    factory,
    "maxAudioBytes",
    opts.maxAudioBytes ?? DEFAULT_MAX_SPEECH_BYTES,
  );

  return async (text: string, options: SpeechCallOptions = {}): Promise<SynthesizedAudio> => {
    if (typeof text !== "string" || text.trim() === "") {
      throw new VoiceProviderFailure("speech", "invalid_request", { reason: "empty_text" });
    }
    const body: SpeechRequestBody = {
      model,
      input: text,
      voice,
      response_format: responseFormat,
      ...(opts.speed === undefined ? {} : { speed: opts.speed }),
      ...(opts.instructions === undefined ? {} : { instructions: opts.instructions }),
    };
    const signal = callSignal(endpoint.timeoutMs, options.signal);
    try {
      return await postSpeech(endpoint, body, maxAudioBytes, signal);
    } catch (err) {
      throw transportFailure("speech", err, signal, endpoint.timeoutMs);
    }
  };
}

/** One `/audio/speech` exchange: the request, the content-type check and the bounded read. */
async function postSpeech(
  endpoint: Parameters<typeof postVoiceRequest>[1],
  body: SpeechRequestBody,
  maxAudioBytes: number,
  signal: AbortSignal,
): Promise<SynthesizedAudio> {
  const response = await postVoiceRequest(
    "speech",
    endpoint,
    "/audio/speech",
    { json: body },
    "audio/*",
    signal,
  );
  const contentType = bareMediaType(response.headers.get("content-type") ?? "");
  if (contentType === "application/json" || contentType.startsWith("text/")) {
    await response.body?.cancel();
    throw new VoiceProviderFailure("speech", "invalid_response", {
      reason: "body_is_not_audio",
      content_type: contentType,
    });
  }
  const audio = await readBoundedBytes("speech", response, maxAudioBytes);
  if (audio.length === 0) throw new VoiceProviderFailure("speech", "empty_audio");
  return { audio, mimeType: speechMediaType(contentType, body.response_format) };
}

/**
 * The media type of the clip: the provider's own `audio/*` label when it sent one, else the one
 * the asked format implies (`application/octet-stream` or no header at all says nothing).
 * `audio/mp3` and `audio/x-wav` are normalised so `text_to_speech` finds them in its table.
 */
function speechMediaType(contentType: string, format: SpeechResponseFormat): string {
  if (contentType === "audio/mp3") return "audio/mpeg";
  if (contentType === "audio/wave" || contentType === "audio/x-wav") return "audio/wav";
  if (contentType.startsWith("audio/")) return contentType;
  return FORMAT_MEDIA_TYPES[format];
}
