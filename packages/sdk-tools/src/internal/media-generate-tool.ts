/**
 * The handler core shared by `video_generate` and `music_generate`: the prompt ceiling, the stem
 * and path checks, the provider call with the run's cancellation signal, the media checks and the
 * atomic write. Each tool adds only its input schema and how that input becomes a request.
 */

import { createHash } from "node:crypto";
import { posix } from "node:path";
import type { CustomTool } from "loopzero-sdk";
import { Tool } from "loopzero-sdk";
import { type ZodObject, type ZodRawShape, z } from "zod";

import { MediaGenerationFailure } from "./media-job-http.js";
import { errorMessage, refusePath, requirePositiveInteger, saveMedia } from "./media-output.js";

/** The media a provider hands back. */
export interface ProducedMedia {
  bytes: Uint8Array;
  mimeType: string;
}

/** What a tool built on this core fixes once. */
interface MediaToolSpec {
  /** `video` or `audio`: the word in the tool's failure codes (`video_too_large`). */
  readonly kind: "video" | "audio";
  /** Prefix of the stem derived from the request when the model names no file. */
  readonly stemPrefix: string;
  /** Media types the tool saves, each with its file extension. */
  readonly extensions: ReadonlyMap<string, string>;
  readonly projectRoot: string;
  readonly outputDir: string;
  readonly maxPromptChars: number;
  readonly maxBytes: number;
  /** Called once per file written, after the write, so an app can attach it to the reply. */
  readonly onSaved: ((media: SavedMedia) => void) | undefined;
}

/** A file a media tool wrote: its path relative to the project root, its bytes and type. */
export interface SavedMedia {
  path: string;
  bytes: Uint8Array;
  mimeType: string;
}

/** One call: the prompt, the model's file name, the request digest input and the provider call. */
export interface MediaToolCall {
  readonly prompt: string;
  readonly filename: string | undefined;
  /** Everything that shapes the output, hashed into the default stem. */
  readonly identity: unknown;
  readonly produce: () => Promise<ProducedMedia>;
}

/** The `filename` input every media tool takes. */
export const MEDIA_FILENAME_FIELD = z
  .string()
  .optional()
  .describe(
    "File name without extension (letters, digits, '.', '_', '-'). Default: derived from the request.",
  );

/** What every media tool's options share. */
export interface MediaToolOptions {
  /** Root the tool writes under. Every path is resolved inside it. */
  projectRoot: string;
  /** Directory for the files, relative to `projectRoot`. Created when absent. */
  outputDir?: string;
  /** Name exposed to the model. */
  name?: string;
  /** Description exposed to the model. */
  description?: string;
  /** Longest prompt sent to the provider, in UTF-16 code units. */
  maxPromptChars?: number;
  /** Called after each file is written, with its relative path, bytes and type. */
  onSaved?: (media: SavedMedia) => void;
}

/** How one media tool is built: its fixed traits, its defaults and how its input becomes a call. */
export interface MediaToolDefinition<Shape extends ZodRawShape> {
  readonly factory: string;
  readonly kind: MediaToolSpec["kind"];
  readonly stemPrefix: string;
  readonly extensions: ReadonlyMap<string, string>;
  readonly options: MediaToolOptions;
  /** The consumer's byte ceiling and the option name a bad value is reported under. */
  readonly maxBytes: { readonly name: string; readonly value: number };
  readonly defaults: {
    readonly name: string;
    readonly description: string;
    readonly outputDir: string;
    readonly maxPromptChars: number;
  };
  readonly inputSchema: ZodObject<Shape>;
  readonly toCall: (
    input: z.infer<ZodObject<Shape>>,
    signal: AbortSignal | undefined,
  ) => MediaToolCall;
}

/** Build a media tool: limits are validated now, so a bad value throws at build time. */
export function createMediaGenerateTool<Shape extends ZodRawShape>(
  definition: MediaToolDefinition<Shape>,
): CustomTool {
  const { factory, options, defaults } = definition;
  const spec: MediaToolSpec = {
    kind: definition.kind,
    stemPrefix: definition.stemPrefix,
    extensions: definition.extensions,
    projectRoot: options.projectRoot,
    outputDir: posix.normalize((options.outputDir ?? defaults.outputDir).replace(/\\/g, "/")),
    maxPromptChars: requirePositiveInteger(
      factory,
      "maxPromptChars",
      options.maxPromptChars ?? defaults.maxPromptChars,
    ),
    maxBytes: requirePositiveInteger(factory, definition.maxBytes.name, definition.maxBytes.value),
    onSaved: options.onSaved,
  };
  return Tool.create({
    name: options.name ?? defaults.name,
    description: options.description ?? defaults.description,
    inputSchema: definition.inputSchema,
    handler: (input, ctx) => runMediaTool(spec, definition.toCall(input, ctx?.signal)),
  });
}

/** `<prefix>-` plus 8 hex digits of the request's sha256, so a retry targets the same file. */
function defaultStem(prefix: string, identity: unknown): string {
  const digest = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  return `${prefix}-${digest.slice(0, 8)}`;
}

/** A provider failure as the model sees it: `cancelled` for an abort, else `generation_failed`. */
function providerFailure(err: unknown): string {
  if (err instanceof MediaGenerationFailure) {
    return JSON.stringify({
      ok: false,
      error: err.code === "aborted" ? "cancelled" : "generation_failed",
      code: err.code,
      message: err.message,
    });
  }
  return JSON.stringify({ ok: false, error: "generation_failed", message: errorMessage(err) });
}

/**
 * Run one call. Order: the prompt length, then the path, then the provider, then the media type,
 * the empty and size checks, then the write. A refused path or an oversize prompt never reaches
 * the provider, and no failure leaves a file behind. Returns the JSON the tool hands the model.
 */
async function runMediaTool(spec: MediaToolSpec, call: MediaToolCall): Promise<string> {
  const { kind } = spec;
  if (call.prompt.length > spec.maxPromptChars) {
    return JSON.stringify({
      ok: false,
      error: "prompt_too_large",
      chars: call.prompt.length,
      max_chars: spec.maxPromptChars,
    });
  }
  const stem = call.filename ?? defaultStem(spec.stemPrefix, call.identity);
  const refused = refusePath(posix.join(spec.outputDir, stem), stem, spec.projectRoot);
  if (refused !== null) return refused;

  let media: ProducedMedia;
  try {
    media = await call.produce();
  } catch (err) {
    return providerFailure(err);
  }
  const extension = spec.extensions.get(media.mimeType);
  if (extension === undefined) {
    return JSON.stringify({
      ok: false,
      error: `unsupported_${kind}_type`,
      mime_type: media.mimeType,
    });
  }
  if (media.bytes.length === 0) return JSON.stringify({ ok: false, error: `empty_${kind}` });
  // `>` and not `>=`: a file of exactly the limit fits.
  if (media.bytes.length > spec.maxBytes) {
    return JSON.stringify({
      ok: false,
      error: `${kind}_too_large`,
      bytes: media.bytes.length,
      max_bytes: spec.maxBytes,
    });
  }
  const relativePath = posix.join(spec.outputDir, `${stem}.${extension}`);
  const saved = await saveMedia(
    spec.projectRoot,
    spec.outputDir,
    relativePath,
    media.bytes,
    media.mimeType,
  );
  if (spec.onSaved !== undefined && (JSON.parse(saved) as { ok: boolean }).ok) {
    spec.onSaved({ path: relativePath, bytes: media.bytes, mimeType: media.mimeType });
  }
  return saved;
}
