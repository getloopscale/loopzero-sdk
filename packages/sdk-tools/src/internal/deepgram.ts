/**
 * What the Deepgram pre-recorded and realtime transcribers share: the key (from the options or
 * `DEEPGRAM_API_KEY`), the API root, and the `/v1/listen` query both send. Deepgram documents one
 * set of query parameters for both routes
 * (https://developers.deepgram.com/reference/speech-to-text/listen-pre-recorded and
 * .../listen-streaming, read 2026-12-03); a repeated parameter such as `keyterm` is sent once per
 * value, which is how Deepgram reads a list.
 */

import { requireNonEmpty } from "./audio-api.js";

/** Deepgram's API root. `/listen` under it serves both pre-recorded and streaming speech-to-text. */
export const DEEPGRAM_BASE_URL = "https://api.deepgram.com/v1";

/** The model sent when none is chosen: Deepgram's current general model, as OpenClaw defaults. */
export const DEFAULT_DEEPGRAM_MODEL = "nova-3";

/** A query value: a list is sent as the same parameter repeated. */
export type DeepgramQueryValue = string | number | boolean | readonly string[];

/** The options both Deepgram transcribers take. */
export interface DeepgramOptions {
  /** Deepgram API key, sent as `Authorization: Token <key>`. Omitted ⇒ `DEEPGRAM_API_KEY`. */
  apiKey?: string;
  /** Where `DEEPGRAM_API_KEY` is read when `apiKey` is omitted. Omitted ⇒ `process.env`. */
  env?: Readonly<Record<string, string | undefined>>;
  /** API root. Omitted ⇒ {@link DEEPGRAM_BASE_URL}. A self-hosted Deepgram goes here. */
  baseUrl?: string;
  /** Model id. Omitted ⇒ {@link DEFAULT_DEEPGRAM_MODEL}. */
  model?: string;
  /** BCP-47 language of the speech, such as `en-US` or `pt-BR`. Omitted ⇒ Deepgram's default. */
  language?: string;
  /** Punctuation, capitals and formatted numbers (`smart_format`). Omitted ⇒ `true`. */
  smartFormat?: boolean;
  /** Words and names to favour (`keyterm`, Nova-3 models), sent one parameter each. */
  keyterms?: readonly string[];
  /**
   * Any other `/listen` parameter, sent as given after the ones above (and replacing one of them
   * when it has the same name): `diarize`, `punctuate`, `detect_language`, `redact`, `tag` and
   * the rest of Deepgram's list.
   */
  query?: Readonly<Record<string, DeepgramQueryValue>>;
}

/** The key from the options, else from `DEEPGRAM_API_KEY`; build-time `TypeError` when neither. */
export function resolveDeepgramKey(factory: string, opts: DeepgramOptions): string {
  const env = opts.env ?? process.env;
  const key = (opts.apiKey ?? env.DEEPGRAM_API_KEY ?? "").trim();
  if (key === "") {
    throw new TypeError(`${factory}: apiKey or DEEPGRAM_API_KEY must be a non-empty string`);
  }
  return key;
}

/** Set `name` to `value`, a list as the parameter repeated. */
export function setQueryValue(params: URLSearchParams, name: string, value: DeepgramQueryValue) {
  params.delete(name);
  if (typeof value === "object") {
    for (const item of value) params.append(name, item);
    return;
  }
  params.set(name, String(value));
}

/** The query both routes send: model, language, smart_format, keyterm. Validates at build time. */
export function deepgramQuery(factory: string, opts: DeepgramOptions): URLSearchParams {
  const params = new URLSearchParams();
  params.set(
    "model",
    requireNonEmpty(factory, "model", opts.model ?? DEFAULT_DEEPGRAM_MODEL).trim(),
  );
  if (opts.language !== undefined) {
    params.set("language", requireNonEmpty(factory, "language", opts.language).trim());
  }
  params.set("smart_format", String(opts.smartFormat ?? true));
  for (const term of opts.keyterms ?? []) {
    params.append("keyterm", requireNonEmpty(factory, "keyterms[]", term));
  }
  return params;
}

/** Apply the consumer's `query` last, so it can add any parameter or replace one set before. */
export function applyExtraQuery(params: URLSearchParams, opts: DeepgramOptions): void {
  for (const [name, value] of Object.entries(opts.query ?? {})) setQueryValue(params, name, value);
}
