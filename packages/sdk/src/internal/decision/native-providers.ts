/**
 * The five native decision providers that serve System One, as data: where each one listens, how
 * it takes its key, its default model, its documented limits, and how it wants images and its own
 * options on the wire. Everything else about a request is shared with Liquid
 * (`system-one-*.ts`).
 *
 * Every value cites the provider's docs, read 2026-12-03. Where OpenClaw's extension
 * (`extensions/<provider>/`) disagrees with the docs, the docs win, and the line says so.
 *
 * Internal module, not part of the public API.
 */

import type { NativeDecisionOptions, NativeDecisionProvider } from "../../types/native-decision.js";
import type { SystemOneDialect, SystemOneQuestionPlan } from "./system-one-codec.js";
import type { MediaSpec } from "./system-one-options.js";

const MIB = 1024 * 1024;
const PNG_JPEG_WEBP = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

/** What `encodeBody` receives for one request. */
export interface NativeBodyInput {
  model: string;
  state: SystemOneQuestionPlan["state"];
  questions: Record<string, Record<string, unknown>>;
  options: NativeDecisionOptions;
}

/** The limits of a model id the provider still serves with other limits than its current one. */
export interface NativeModelLimits {
  maxQuestions: number;
  maxOptions: number;
  images: number;
}

/** One provider, as data. */
export interface NativeProviderSpec {
  dialect: SystemOneDialect;
  defaultBaseUrl: string;
  defaultModel: string;
  /** The variables the key is read from when the caller passes none, in order. */
  apiKeyVariables: readonly string[];
  authHeaders: (apiKey: string) => Record<string, string>;
  /** The images the provider takes; absent when its System One endpoint takes none. */
  images?: MediaSpec;
  encodeBody: (input: NativeBodyInput) => Record<string, unknown>;
  /** Model ids with limits of their own, keyed by id. */
  modelLimits?: Readonly<Record<string, NativeModelLimits>>;
}

const bearer = (apiKey: string): Record<string, string> => ({ authorization: `Bearer ${apiKey}` });

function plainBody(input: NativeBodyInput): Record<string, unknown> {
  return { model: input.model, state: input.state, questions: input.questions };
}

/** Celeris names each image so state and questions can refer to it: `image_1`, `image_2`, ... */
function celerisBody(input: NativeBodyInput): Record<string, unknown> {
  const { images } = input.options;
  if (images === undefined) return plainBody(input);
  const named = Object.fromEntries(images.map((url, index) => [`image_${index + 1}`, url]));
  return { ...plainBody(input), x_celeris: { images: named } };
}

/** GLiDE reads images only inside an array state, as `image_url` parts after the text. */
function fastinoBody(input: NativeBodyInput): Record<string, unknown> {
  const { images, store } = input.options;
  const body = { ...plainBody(input), store: store ?? false };
  if (images === undefined) return body;
  const text = typeof input.state === "string" ? input.state : JSON.stringify(input.state);
  const parts = images.map((url) => ({ type: "image_url", image_url: { url } }));
  const state = text.length > 0 ? [{ type: "text", text }, ...parts] : parts;
  return { ...body, state };
}

function levantoBody(input: NativeBodyInput): Record<string, unknown> {
  const { reasoning } = input.options;
  return reasoning === undefined ? plainBody(input) : { ...plainBody(input), reasoning };
}

function naceBody(input: NativeBodyInput): Record<string, unknown> {
  const { images } = input.options;
  return images === undefined ? plainBody(input) : { ...plainBody(input), images };
}

/** SubQ takes `{ mediaType, base64 }` objects, "No URL and no `data:` prefix". */
function subqBody(input: NativeBodyInput): Record<string, unknown> {
  const { images } = input.options;
  if (images === undefined) return plainBody(input);
  const objects = images.map((url) => {
    const comma = url.indexOf(",");
    return { mediaType: url.slice("data:".length, url.indexOf(";")), base64: url.slice(comma + 1) };
  });
  return { ...plainBody(input), images: objects };
}

const RETIRED_SUBQ_LIMITS: NativeModelLimits = { maxQuestions: 128, maxOptions: 255, images: 4 };

export const NATIVE_PROVIDERS: Record<NativeDecisionProvider, NativeProviderSpec> = {
  // https://docs.celeris.ai/decisions.md: 512 questions, 512 options, 64 levels, 8 images, an
  // 8 MiB body; confidence on every choice and score. OpenClaw sends Celeris the OpenAI Decisions
  // wire (`/v1/decisions`) with 255 options; Celeris serves both and documents 512.
  celeris: {
    dialect: {
      displayName: "Celeris",
      positionField: "score",
      requireConfidence: true,
      readBooleanConfidence: true,
      maxQuestions: 512,
      bodyLimit: { bytes: 8 * MIB, inclusive: true },
      maxOptions: 512,
      maxLevels: 64,
    },
    defaultBaseUrl: "https://inference.celeris.ai/celeris-1-decision/v1",
    defaultModel: "celeris-1.1-decision",
    apiKeyVariables: ["CELERIS_API_KEY"],
    authHeaders: bearer,
    images: { field: "images", limit: 8, pattern: PNG_JPEG_WEBP, kinds: "PNG, JPEG or WebP" },
    encodeBody: celerisBody,
  },
  // https://docs.fastino.ai/inference/systemone.md: `X-API-Key` (Bearer also accepted), 255
  // options and levels, 4 images; `score` is the most probable level and `expected_level` the
  // weighted one. The docs give no question or body limit; 256 questions is OpenClaw's bound.
  fastino: {
    dialect: {
      displayName: "Fastino",
      positionField: "expected_level",
      requireConfidence: true,
      readBooleanConfidence: true,
      maxQuestions: 256,
      maxOptions: 255,
      maxLevels: 255,
    },
    defaultBaseUrl: "https://api.fastino.ai/v1",
    defaultModel: "fastino/GLiDE",
    apiKeyVariables: ["FASTINO_API_KEY"],
    authHeaders: (apiKey) => ({ "x-api-key": apiKey }),
    images: {
      field: "images",
      limit: 4,
      pattern: /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/,
      kinds: "PNG, JPEG, GIF or WebP",
    },
    encodeBody: fastinoBody,
  },
  // https://docs.levanto.ai/systemone.md: base `https://api.levanto.ai`, 64 questions, 2 to 256
  // options, 2 to 26 levels, no images ("Images are on `/decide` and `/decide/batch` only").
  // OpenClaw uses Sage's native `/decide` wire at `https://sage.levanto.ai` instead.
  levanto: {
    dialect: {
      displayName: "Levanto",
      positionField: "score",
      requireConfidence: true,
      readBooleanConfidence: true,
      maxQuestions: 64,
      maxOptions: 256,
      maxLevels: 26,
    },
    defaultBaseUrl: "https://api.levanto.ai/v1",
    defaultModel: "levanto-sage-2",
    apiKeyVariables: ["LEVANTO_API_KEY"],
    authHeaders: bearer,
    encodeBody: levantoBody,
  },
  // https://console.nace.ai/docs/drex/api-reference/systemone.md: 512 questions, 255 options or
  // levels, 8 images, 4194304 bytes for state, questions and images serialized together (checked
  // here on the whole body, a few bytes stricter). OpenClaw sends the OpenAI Decisions wire.
  nace: {
    dialect: {
      displayName: "Nace",
      positionField: "score",
      requireConfidence: true,
      readBooleanConfidence: true,
      maxQuestions: 512,
      bodyLimit: { bytes: 4 * MIB, inclusive: true },
      maxOptions: 255,
      maxLevels: 255,
    },
    defaultBaseUrl: "https://console.nace.ai/v1",
    defaultModel: "drex-max-v1.2",
    apiKeyVariables: ["NACE_API_KEY"],
    authHeaders: bearer,
    images: { field: "images", limit: 8, pattern: PNG_JPEG_WEBP, kinds: "PNG, JPEG or WebP" },
    encodeBody: naceBody,
  },
  // https://docs.subq.ai/markdown/endpoints/decisions-api.md, read 2026-12-07: 1 to 256 questions,
  // 2 to 2500 options, 2 to 10 levels, 16 images, a 13 MiB body, and a score answer that echoes the
  // levels sent as `legend`. "The retired IDs `subq-snap-1.1` and `subq-snap-preview` keep the
  // earlier limits: 4 images, 128 questions, and 255 options per choice question", which are
  // OpenClaw's bounds; OpenClaw refuses `subq-snap-preview` outright, while the docs still serve it.
  subq: {
    dialect: {
      displayName: "SubQ",
      positionField: "score",
      requireConfidence: true,
      readBooleanConfidence: true,
      maxQuestions: 256,
      bodyLimit: { bytes: 13 * MIB, inclusive: true },
      maxOptions: 2_500,
      maxLevels: 10,
      scoreLegend: true,
    },
    defaultBaseUrl: "https://api.subq.ai/v1",
    defaultModel: "subq-snap-1.3",
    apiKeyVariables: ["SUBQ_API_KEY"],
    authHeaders: bearer,
    images: { field: "images", limit: 16, pattern: PNG_JPEG_WEBP, kinds: "PNG, JPEG or WebP" },
    encodeBody: subqBody,
    modelLimits: {
      "subq-snap-1.1": RETIRED_SUBQ_LIMITS,
      "subq-snap-preview": RETIRED_SUBQ_LIMITS,
    },
  },
};

/** `provider`'s spec with the limits of `model` applied, when that model has limits of its own. */
export function nativeSpecFor(provider: NativeDecisionProvider, model: string): NativeProviderSpec {
  const spec = NATIVE_PROVIDERS[provider];
  const limits = spec.modelLimits?.[model];
  if (limits === undefined) return spec;
  const { maxQuestions, maxOptions } = limits;
  return {
    ...spec,
    dialect: { ...spec.dialect, maxQuestions, maxOptions },
    ...(spec.images !== undefined ? { images: { ...spec.images, limit: limits.images } } : {}),
  };
}
