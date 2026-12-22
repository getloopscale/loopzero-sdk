---
"loopzero-sdk-tools": minor
---

`loopzero-sdk-tools/media` measures and sets loudness. `measureLoudness` reads a file's EBU R 128 integrated loudness, true peak, range and short-term curve. `placeSounds` writes a silent track with each short sound starting at its instant, such as clicks under a product film. `mixToLoudness` sums tracks with their gains and fades, then brings the sum to an integrated loudness (default -16 LUFS) under a true peak ceiling (default -1.5 dBTP), reading the first gain off the sum so loud sounds over a quiet track are counted before the limiter. Failures are `AudioMixError` with a stable `code`.
