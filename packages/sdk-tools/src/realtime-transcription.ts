/**
 * Realtime (streaming) speech-to-text (OC-103): a session that takes audio chunks as they are
 * recorded and yields transcripts as the provider produces them, interim and final, with the
 * provider's turn and voice-activity signals. Backends implement {@link RealtimeTranscriber};
 * {@link createDeepgramRealtimeTranscriber} is the first.
 *
 * A session is an async iterable with one reader. It ends after {@link
 * RealtimeTranscriptionSession.close} has drained the provider, and throws a
 * {@link VoiceProviderFailure} (`operation: "transcription"`) on a failure it cannot recover from:
 * that error is the only way a fatal failure is reported, so read the session to its end.
 */

import { VoiceProviderFailure } from "./internal/audio-api.js";

/** One recognised word, with its timing in seconds from the start of the connection's audio. */
export interface RealtimeWord {
  readonly word: string;
  /** The word as written with `smart_format` or `punctuate`: capitals and punctuation. */
  readonly punctuatedWord?: string;
  readonly startSeconds: number;
  readonly endSeconds: number;
  readonly confidence: number;
  /** The speaker index, with diarization on. */
  readonly speaker?: number;
}

/**
 * What a realtime session yields.
 *
 * - `transcript`: one recognition result. `isFinal: false` is an interim guess the provider will
 *   revise; `isFinal: true` is settled for its span of audio. `speechFinal` says the speaker paused
 *   (endpointing), `fromFinalize` that it answers a {@link RealtimeTranscriptionSession.finalize}.
 * - `turn`: the settled text of one turn of speech, the final transcripts since the previous turn
 *   joined with spaces. Emitted at `speechFinal`, at a finalize answer, at `utterance_end`, and for
 *   the settled part of a turn a dropped connection interrupted. Interim text is never in a turn.
 * - `speech_started`: voice activity began, before any transcript of it.
 * - `utterance_end`: a gap after the last final word, even where background noise kept
 *   endpointing from firing.
 * - `metadata`: the provider's summary, sent after the stream is closed.
 * - `provider_error`: an error message the provider sent without closing the stream, such as a
 *   malformed control message. The stream continues.
 * - `disconnected` / `reconnected`: the connection dropped and is being reopened, or was reopened.
 *   Word timings restart from zero on the new connection.
 * - `audio_dropped`: audio queued during a reconnect passed its ceiling and the oldest was dropped.
 */
export type RealtimeTranscriptionEvent =
  | {
      readonly type: "transcript";
      readonly text: string;
      readonly isFinal: boolean;
      readonly speechFinal: boolean;
      readonly fromFinalize: boolean;
      readonly startSeconds: number;
      readonly durationSeconds: number;
      readonly confidence?: number;
      readonly words: readonly RealtimeWord[];
    }
  | { readonly type: "turn"; readonly text: string }
  | { readonly type: "speech_started"; readonly timestampSeconds: number }
  | { readonly type: "utterance_end"; readonly lastWordEndSeconds: number }
  | { readonly type: "metadata"; readonly requestId?: string; readonly durationSeconds?: number }
  | { readonly type: "provider_error"; readonly variant?: string; readonly description: string }
  | {
      readonly type: "disconnected";
      readonly closeCode: number;
      readonly closeReason: string;
      readonly attempt: number;
    }
  | { readonly type: "reconnected"; readonly attempt: number }
  | { readonly type: "audio_dropped"; readonly bytes: number };

/** An open realtime transcription stream. */
export interface RealtimeTranscriptionSession extends AsyncIterable<RealtimeTranscriptionEvent> {
  /**
   * Send one chunk of audio, in the encoding the session was opened with. An empty chunk is
   * skipped. Throws `invalid_request` once the session is closing or closed.
   */
  sendAudio(chunk: Uint8Array): void;
  /** Ask the provider to settle the audio it holds now, without closing the stream. */
  finalize(): void;
  /**
   * Ask the provider to finish: it settles the remaining audio, sends its last results and its
   * metadata, and closes. Resolves once the connection is shut; the session's iteration then ends,
   * or throws `timeout` (`phase: "close"`) when the provider did not close in time. Calling it
   * again returns the same promise.
   */
  close(): Promise<void>;
}

/** Options of opening one realtime session. */
export interface RealtimeSessionCallOptions {
  /** Aborts the session: the connection is closed at once and the iteration throws `aborted`. */
  signal?: AbortSignal;
}

/** A realtime speech-to-text backend: opens a session, resolving once it accepts audio. */
export type RealtimeTranscriber = (
  options?: RealtimeSessionCallOptions,
) => Promise<RealtimeTranscriptionSession>;

/** Send every chunk of `audio`, then close the session; abort it on the first error. */
async function pump(
  session: RealtimeTranscriptionSession,
  audio: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
  stop: AbortController,
): Promise<void> {
  try {
    for await (const chunk of audio) {
      if (stop.signal.aborted) return;
      session.sendAudio(chunk);
    }
    await session.close();
  } catch (err) {
    stop.abort(err);
  }
}

/**
 * Transcribe an audio stream: open a session with `transcriber`, send each chunk of `audio` as it
 * arrives, close the session when `audio` ends, and yield the session's events until it has
 * drained. Breaking out of the loop closes the connection. An error thrown by `audio` closes the
 * connection and is rethrown here; a provider failure is thrown as a {@link VoiceProviderFailure}.
 */
export async function* transcribeAudioStream(
  transcriber: RealtimeTranscriber,
  audio: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
  options: RealtimeSessionCallOptions = {},
): AsyncGenerator<RealtimeTranscriptionEvent, void, undefined> {
  const stop = new AbortController();
  const signal =
    options.signal === undefined ? stop.signal : AbortSignal.any([stop.signal, options.signal]);
  const session = await transcriber({ signal });
  // `pump` never rejects: a failure of the source aborts the session and is rethrown below.
  void pump(session, audio, stop);
  try {
    for await (const event of session) yield event;
  } catch (err) {
    // The session failed because the audio source did: the source's error is the cause to report.
    const reason: unknown = stop.signal.reason;
    if (stop.signal.aborted && !(reason instanceof VoiceProviderFailure)) throw reason;
    throw err;
  } finally {
    if (!stop.signal.aborted) stop.abort(new VoiceProviderFailure("transcription", "aborted"));
  }
}
