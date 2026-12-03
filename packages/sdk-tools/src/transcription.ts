/**
 * Speech-to-text for inbound audio (OC-103), with two backends behind one {@link Transcriber} type.
 *
 * - {@link createOpenAiCompatibleTranscriber}: `POST /audio/transcriptions` as OpenAI defines it
 *   (multipart: `file`, `model`, optional `language` and `prompt`; answer `{ text }`). OpenRouter
 *   serves the same route and documents that it "also accepts OpenAI-style multipart/form-data
 *   requests", with uploads capped at 25 MB and a default answer of `{ text, usage }`
 *   (https://openrouter.ai/docs/guides/overview/multimodal/stt, read 2026-12-01).
 * - {@link createChatAudioTranscriber}: a chat model that accepts audio input, through
 *   `POST /chat/completions` with an `input_audio` content part `{ data: <base64>, format }`.
 *   OpenRouter documents that audio "must be base64-encoded - direct URLs are not supported", and
 *   that Chat Completions accepts the format strings the provider supports, such as `wav`, `mp3`,
 *   `aiff`, `aac`, `ogg`, `flac`, `m4a`, `pcm16` and `pcm24`
 *   (https://openrouter.ai/docs/guides/overview/multimodal/audio, read 2026-12-01). This is the
 *   backend that needs no speech-specific model: `google/gemini-2.5-flash-lite` on OpenRouter
 *   transcribes through it.
 *
 * The input is an {@link AudioClip}: bytes plus a media type, which is what a gateway adapter's
 * `InboundAudio` gives after `await audio.read()`. A clip whose media type neither backend can
 * name a format for is refused before any request (`unsupported_audio_type`). Failures reject
 * with a {@link VoiceProviderFailure} (`operation: "transcription"`).
 */

import {
  bareMediaType,
  callSignal,
  postVoiceRequest,
  readBoundedJson,
  requireNonEmpty,
  resolveEndpoint,
  transportFailure,
  type VoiceEndpointOptions,
  VoiceProviderFailure,
} from "./internal/audio-api.js";
import { requirePositiveInteger } from "./internal/fixed-origin-client.js";

/** Audio to transcribe: the encoded bytes and their media type. */
export interface AudioClip {
  /** The encoded audio, such as an Ogg/Opus voice note or an MP3. */
  readonly data: Uint8Array;
  /** The media type of `data`, such as `audio/ogg` or `audio/mpeg`; parameters are ignored. */
  readonly mediaType: string;
  /** A file name to upload under; omitted ⇒ `audio.<extension of the media type>`. */
  readonly filename?: string;
}

/** What a transcription produced. */
export interface Transcription {
  /** The spoken words, trimmed. Never empty: an empty answer rejects with `empty_transcript`. */
  readonly text: string;
}

/** Options of one transcription call. */
export interface TranscriptionCallOptions {
  /** Cancels the call; the rejection is `aborted`. */
  signal?: AbortSignal;
}

/** A speech-to-text backend. Rejects with a {@link VoiceProviderFailure}. */
export type Transcriber = (
  clip: AudioClip,
  options?: TranscriptionCallOptions,
) => Promise<Transcription>;

/**
 * Media types mapped to the short format name both APIs use (the `format` of `input_audio`, and
 * the extension of the uploaded file). A closed table: an unlisted type is refused by name rather
 * than sent under a guessed label the provider would misread.
 */
const AUDIO_FORMATS = new Map<string, string>([
  ["audio/wav", "wav"],
  ["audio/x-wav", "wav"],
  ["audio/wave", "wav"],
  ["audio/mpeg", "mp3"],
  ["audio/mp3", "mp3"],
  ["audio/ogg", "ogg"],
  ["audio/opus", "ogg"],
  ["audio/flac", "flac"],
  ["audio/x-flac", "flac"],
  ["audio/aac", "aac"],
  ["audio/mp4", "m4a"],
  ["audio/m4a", "m4a"],
  ["audio/x-m4a", "m4a"],
  ["audio/aiff", "aiff"],
  ["audio/x-aiff", "aiff"],
  ["audio/webm", "webm"],
]);

/** The format name of a clip's media type, or the failure that refuses it. */
export function audioFormatOf(mediaType: string): string {
  const format = AUDIO_FORMATS.get(bareMediaType(mediaType));
  if (format === undefined) {
    throw new VoiceProviderFailure("transcription", "unsupported_audio_type", {
      media_type: mediaType,
    });
  }
  return format;
}

/** Default ceiling on the clip sent: 25 MiB, the upload cap OpenAI and OpenRouter document. */
export const DEFAULT_MAX_TRANSCRIPTION_AUDIO_BYTES = 25 * 1024 * 1024;

/** Ceiling on the JSON answer read back. */
const MAX_ANSWER_BYTES = 1024 * 1024;

/** Options shared by both transcription backends. */
interface TranscriberOptions extends VoiceEndpointOptions {
  /** Model id, such as `whisper-1`, `openai/whisper-1` or `google/gemini-2.5-flash-lite`. */
  model: string;
  /** ISO-639-1 language of the speech, such as `en` or `pt`; a hint, omitted ⇒ detected. */
  language?: string;
  /** Largest clip sent. Omitted ⇒ {@link DEFAULT_MAX_TRANSCRIPTION_AUDIO_BYTES}. */
  maxAudioBytes?: number;
}

/** Options for {@link createOpenAiCompatibleTranscriber}. */
export interface OpenAiCompatibleTranscriberOptions extends TranscriberOptions {
  /** Vocabulary or context the model should expect (names, jargon); sent as `prompt`. */
  prompt?: string;
}

/** Options for {@link createChatAudioTranscriber}. */
export interface ChatAudioTranscriberOptions extends TranscriberOptions {
  /** The instruction sent beside the audio. Omitted ⇒ {@link DEFAULT_TRANSCRIPTION_INSTRUCTION}. */
  instruction?: string;
}

/** What the chat backend asks the model, unless the consumer passes its own instruction. */
export const DEFAULT_TRANSCRIPTION_INSTRUCTION =
  "Transcribe the speech in this audio verbatim, in the language it is spoken. Reply with the " +
  "transcript only: no preface, no quotes, no commentary. If there is no speech, reply with nothing.";

/** The chat-completions body the chat backend posts. */
export interface ChatAudioTranscriptionRequestBody {
  model: string;
  messages: [
    {
      role: "user";
      content: [
        { type: "text"; text: string },
        { type: "input_audio"; input_audio: { data: string; format: string } },
      ];
    },
  ];
  temperature: 0;
}

interface ResolvedTranscriber {
  readonly endpoint: ReturnType<typeof resolveEndpoint>;
  readonly model: string;
  readonly maxAudioBytes: number;
}

function resolveTranscriber(factory: string, opts: TranscriberOptions): ResolvedTranscriber {
  const endpoint = resolveEndpoint(factory, opts);
  const model = requireNonEmpty(factory, "model", opts.model);
  if (opts.language !== undefined) requireNonEmpty(factory, "language", opts.language);
  const maxAudioBytes = requirePositiveInteger(
    factory,
    "maxAudioBytes",
    opts.maxAudioBytes ?? DEFAULT_MAX_TRANSCRIPTION_AUDIO_BYTES,
  );
  return { endpoint, model, maxAudioBytes };
}

/**
 * Refuse a clip no backend should send: not bytes, empty, too large, or of an unknown type.
 * Answers the clip's format name. Shared by every transcription backend.
 *
 * @internal
 */
export function checkClip(clip: AudioClip, maxAudioBytes: number): string {
  if (!(clip?.data instanceof Uint8Array)) {
    throw new VoiceProviderFailure("transcription", "invalid_request", {
      reason: "data_not_bytes",
    });
  }
  if (clip.data.length === 0) throw new VoiceProviderFailure("transcription", "empty_audio");
  if (clip.data.length > maxAudioBytes) {
    throw new VoiceProviderFailure("transcription", "too_large", {
      bytes: clip.data.length,
      max_bytes: maxAudioBytes,
    });
  }
  return audioFormatOf(clip.mediaType);
}

function transcriptOf(text: string): Transcription {
  const trimmed = text.trim();
  if (trimmed === "") throw new VoiceProviderFailure("transcription", "empty_transcript");
  return { text: trimmed };
}

/**
 * Build a transcriber over an OpenAI-compatible `/audio/transcriptions` endpoint (multipart).
 *
 * Throws at build time on a missing key or model, a base URL that is not http(s), or a limit that
 * is not a positive integer.
 */
export function createOpenAiCompatibleTranscriber(
  opts: OpenAiCompatibleTranscriberOptions,
): Transcriber {
  const { endpoint, model, maxAudioBytes } = resolveTranscriber(
    "createOpenAiCompatibleTranscriber",
    opts,
  );

  return async (clip, options = {}) => {
    const format = checkClip(clip, maxAudioBytes);
    const form = new FormData();
    const blob = new Blob([clip.data], { type: bareMediaType(clip.mediaType) });
    form.append("file", blob, clip.filename ?? `audio.${format}`);
    form.append("model", model);
    form.append("response_format", "json");
    if (opts.language !== undefined) form.append("language", opts.language);
    if (opts.prompt !== undefined) form.append("prompt", opts.prompt);
    const signal = callSignal(endpoint.timeoutMs, options.signal);
    let answer: unknown;
    try {
      const response = await postVoiceRequest(
        "transcription",
        endpoint,
        "/audio/transcriptions",
        { form },
        "application/json",
        signal,
      );
      answer = await readBoundedJson("transcription", response, MAX_ANSWER_BYTES);
    } catch (err) {
      throw transportFailure("transcription", err, signal, endpoint.timeoutMs);
    }
    const text = (answer as { text?: unknown } | null)?.text;
    if (typeof text !== "string") {
      throw new VoiceProviderFailure("transcription", "invalid_response", {
        reason: "no_text_field",
      });
    }
    return transcriptOf(text);
  };
}

/**
 * Build a transcriber over a chat model that accepts audio input (`/chat/completions` with an
 * `input_audio` part). The model is asked for the transcript only, at temperature 0.
 *
 * Throws at build time on a missing key or model, a base URL that is not http(s), or a limit that
 * is not a positive integer.
 */
export function createChatAudioTranscriber(opts: ChatAudioTranscriberOptions): Transcriber {
  const { endpoint, model, maxAudioBytes } = resolveTranscriber("createChatAudioTranscriber", opts);
  const baseInstruction = opts.instruction ?? DEFAULT_TRANSCRIPTION_INSTRUCTION;
  const instruction =
    opts.language === undefined
      ? baseInstruction
      : `${baseInstruction} The speech is in the language with ISO-639-1 code "${opts.language}".`;

  return async (clip, options = {}) => {
    const format = checkClip(clip, maxAudioBytes);
    const body: ChatAudioTranscriptionRequestBody = {
      model,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: instruction },
            {
              type: "input_audio",
              input_audio: { data: Buffer.from(clip.data).toString("base64"), format },
            },
          ],
        },
      ],
      temperature: 0,
    };
    const signal = callSignal(endpoint.timeoutMs, options.signal);
    let answer: unknown;
    try {
      const response = await postVoiceRequest(
        "transcription",
        endpoint,
        "/chat/completions",
        { json: body },
        "application/json",
        signal,
      );
      answer = await readBoundedJson("transcription", response, MAX_ANSWER_BYTES);
    } catch (err) {
      throw transportFailure("transcription", err, signal, endpoint.timeoutMs);
    }
    return transcriptOf(chatAnswerText(answer));
  };
}

/**
 * The text of the first choice. `content` is a string on OpenAI and OpenRouter; a list of
 * `{ type: "text", text }` parts is joined, since some compatible servers answer that way. A body
 * with an `error` object but a 200 status (OpenRouter does this when the upstream fails mid-way)
 * is `upstream_error` with the provider's message.
 */
function chatAnswerText(answer: unknown): string {
  const body = answer as {
    choices?: Array<{ message?: { content?: unknown } }>;
    error?: { message?: unknown };
  } | null;
  if (body?.error !== undefined) {
    const message = body.error?.message;
    throw new VoiceProviderFailure("transcription", "upstream_error", {
      ...(typeof message === "string" ? { provider_message: message.slice(0, 300) } : {}),
    });
  }
  const content = body?.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part: { type?: unknown; text?: unknown }) =>
        part?.type === "text" && typeof part.text === "string" ? part.text : "",
      )
      .join("");
  }
  if (content === null) return "";
  throw new VoiceProviderFailure("transcription", "invalid_response", {
    reason: "no_message_content",
  });
}
