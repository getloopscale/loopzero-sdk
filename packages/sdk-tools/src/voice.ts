/**
 * `loopzero-sdk-tools/voice`: speech synthesis and transcription backends (OC-102, OC-103), over
 * HTTP or, for transcription, with whisper.cpp's `whisper-cli` on the local machine, plus
 * realtime transcription of a live audio stream over Deepgram's WebSocket.
 *
 * Its own entry rather than the barrel: `dist/index.js` has a gzip budget, and an app that only
 * runs file tools should not load HTTP clients it never calls.
 */

export {
  createDeepgramRealtimeTranscriber,
  type DeepgramRealtimeTranscriberOptions,
  type DeepgramStreamEncoding,
} from "./deepgram-realtime.js";
export {
  createDeepgramTranscriber,
  type DeepgramTranscriber,
  type DeepgramTranscriberOptions,
  type DeepgramTranscription,
} from "./deepgram-transcription.js";
export {
  OPENROUTER_BASE_URL,
  type VoiceEndpointOptions,
  type VoiceFailureCode,
  type VoiceFailureDetail,
  type VoiceFetch,
  VoiceProviderFailure,
} from "./internal/audio-api.js";
export {
  DEEPGRAM_BASE_URL,
  DEFAULT_DEEPGRAM_MODEL,
  type DeepgramOptions,
  type DeepgramQueryValue,
} from "./internal/deepgram.js";
export {
  type RealtimeSessionCallOptions,
  type RealtimeTranscriber,
  type RealtimeTranscriptionEvent,
  type RealtimeTranscriptionSession,
  type RealtimeWord,
  transcribeAudioStream,
} from "./realtime-transcription.js";
export {
  createOpenAiCompatibleSpeechSynthesizer,
  DEFAULT_MAX_SPEECH_BYTES,
  type OpenAiCompatibleSpeechOptions,
  type SpeechCallOptions,
  type SpeechRequestBody,
  type SpeechResponseFormat,
  type SpeechSynthesizer,
} from "./speech-synthesis.js";
export type { SynthesizedAudio, TextToSpeechCallback } from "./text-to-speech.js";
export {
  type AudioClip,
  audioFormatOf,
  type ChatAudioTranscriberOptions,
  type ChatAudioTranscriptionRequestBody,
  createChatAudioTranscriber,
  createOpenAiCompatibleTranscriber,
  DEFAULT_MAX_TRANSCRIPTION_AUDIO_BYTES,
  DEFAULT_TRANSCRIPTION_INSTRUCTION,
  type OpenAiCompatibleTranscriberOptions,
  type Transcriber,
  type Transcription,
  type TranscriptionCallOptions,
} from "./transcription.js";
export {
  createWhisperCliTranscriber,
  DEFAULT_WHISPER_CLI_TIMEOUT_MS,
  type WhisperCliTranscriberOptions,
} from "./whisper-cli.js";
