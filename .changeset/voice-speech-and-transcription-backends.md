---
"loopzero-sdk-tools": minor
---

Add `loopzero-sdk-tools/voice` with speech and transcription backends. `createOpenAiCompatibleSpeechSynthesizer` calls any OpenAI-compatible `/audio/speech` endpoint, OpenRouter's included, and its result can be passed straight to `createTextToSpeechTool` as `synthesize`. `createOpenAiCompatibleTranscriber` uploads a clip to `/audio/transcriptions`, and `createChatAudioTranscriber` sends it as an `input_audio` part to a chat model that takes audio, such as `google/gemini-2.5-flash-lite` on OpenRouter. The key and the base URL are always passed in, never read from the environment. Redirects are not followed, and every call has a deadline and a size ceiling. Failures reject with `VoiceProviderFailure`, which carries the operation, a code (`unauthorized`, `payment_required`, `rate_limited`, `invalid_request`, `unsupported_audio_type`, `empty_transcript`, `timeout` and others) and the provider's own message.
