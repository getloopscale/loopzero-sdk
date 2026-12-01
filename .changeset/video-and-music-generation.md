---
"loopzero-sdk-tools": minor
---

Add `loopzero-sdk-tools/media-generation`, with `video_generate` and `music_generate` tools and their provider backends.

- `createVideoGenerateTool` and `createMusicGenerateTool` save the clip or track under the project root (`videos/`, `music/`) with the confinement of `image_generate`, pass the run's cancellation signal to the provider, and call `onSaved` with the bytes so an app can attach the file to its reply. Defaults: 16 MiB per clip, 32 MiB per track.
- `createOpenRouterVideoGenerator` runs a job on OpenRouter's `/videos` API: submit, poll until terminal, download, under one deadline. It reaches Veo, Seedance, Hailuo, Grok Imagine, Runway and Wan with one key.
- `createOpenRouterMusicGenerator` streams a Google Lyria 3 track from OpenRouter's chat completions and decodes it as it arrives.
- `createFalVideoGenerator` and `createFalMusicGenerator` use fal's queue API, and cancel the queued job when the call is aborted or times out.
- Every backend rejects with a typed `MediaGenerationFailure` (`operation`, `code`, `detail`).
