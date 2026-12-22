/**
 * `loopzero-sdk-tools/media`: assembling and checking a delivery MP4, and mixing narration over
 * music. Both shell out to `ffmpeg` and `ffprobe`, which must be on PATH.
 *
 * Its own entry rather than the barrel: `dist/index.js` has a gzip budget, and an app that only
 * runs file tools should not load DSP it never calls.
 */

export {
  AUDIO_MIX_SAMPLE_RATE,
  type LoudnessMeasure,
  type LoudnessTrack,
  type MixToLoudnessOptions,
  measureLoudness,
  mixToLoudness,
  type PlacedSound,
  type PlaceSoundsOptions,
  placeSounds,
} from "./audio-mix.js";
export {
  type AssembleDeliveryOptions,
  assembleDelivery,
  type DeliveryAudioTrack,
  type DeliveryChapter,
  type DeliverySubtitleCue,
  type DeliverySubtitles,
} from "./media-delivery.js";
export {
  AudioMixError,
  type AudioMixErrorCode,
  MediaDeliveryError,
  type MediaDeliveryErrorCode,
  MediaFailure,
  type MediaFailureDetail,
  NarrationMixError,
  type NarrationMixErrorCode,
} from "./media-errors.js";
export {
  type DeliveryExpectation,
  type DeliveryProbeExpectation,
  probeDelivery,
} from "./media-probe.js";
export { disableSubtitleTrack } from "./mp4-subtitle-track.js";
export {
  type MixNarrationOptions,
  mixNarration,
  NARRATION_SAMPLE_RATE,
  type NarrationBedPoint,
  type NarrationMixResult,
  type NarrationTake,
} from "./narration-mix.js";
