---
"loopzero-sdk-tools": minor
---

Add `createWhisperCliTranscriber` to `loopzero-sdk-tools/voice`, a `Transcriber` that runs whisper.cpp's `whisper-cli` as a child process on the local machine, so a voice note is transcribed without a network call or a key. It takes the path of a ggml model, writes the clip to a temporary directory it removes afterwards, and converts any clip that is not WAV, MP3 or FLAC (an Ogg/Opus or AAC voice note) to 16 kHz mono WAV with `ffmpeg` first. Each call has a deadline (5 minutes by default) that kills the process. Failures reject with `VoiceProviderFailure`, which gains the codes `binary_not_found` and `process_failed`; the latter carries the exit code and the last 300 characters of stderr.
