/**
 * The native decision providers, as data: where each one listens, how it takes its key, its default
 * model, its documented limits, and how it wants images and its own options on the wire. Everything
 * else about a request is shared with Liquid (`system-one-*.ts`). Providers whose wire is not System
 * One (OpenAI, Google, the AI Gateway) are translated to and from it (`decision-wires.ts`).
 *
 * Every value cites the provider's docs, read on the date its comment gives. Where OpenClaw's
 * extension (`extensions/<provider>/`) or the Vercel AI SDK's provider (vercel/ai `94bffe07`, read
 * 2026-12-20) disagrees with the docs, the docs win, and the line says so. A limit no source states
 * is a bound of this SDK, and its line says that too.
 *
 * Internal module, not part of the public API.
 */

import type { NativeDecisionOptions, NativeDecisionProvider } from "../../types/native-decision.js";
import {
  fromGoogleDecisions,
  fromOpenAiDecisions,
  googleDecisionsBody,
  inlineImage,
  openAiDecisionsBody,
} from "./decision-wires.js";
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
  /** The path after the base URL. Default `/systemone`. */
  path?: string;
  /** The whole endpoint, for a provider whose URL is built from options (Vertex AI). */
  endpointFor?: (options: NativeDecisionOptions) => string;
  /** Headers a request needs besides the credential, from the options. */
  extraHeaders?: (options: NativeDecisionOptions) => Record<string, string>;
  /** Turns the provider's 2xx body into a System One body (`decision-wires.ts`). */
  decodePayload?: (
    payload: unknown,
    context: { model: string; names: readonly string[] },
  ) => unknown;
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
  const objects = images.map((url) => inlineImage(url));
  return { ...plainBody(input), images: objects };
}

const PNG_JPEG = /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/;
const PNG_JPEG_WEBP_GIF = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;
const apiKeyHeader = (apiKey: string): Record<string, string> => ({ "x-api-key": apiKey });

/**
 * TypeSafe reads an image where its placeholder appears: `assets` maps each placeholder to the
 * image, and the state names the placeholders. A text state gets them on lines after it, an object
 * state under `images`.
 */
function typesafeBody(input: NativeBodyInput): Record<string, unknown> {
  const { images } = input.options;
  if (images === undefined) return plainBody(input);
  const refs = images.map((_, index) => `<<image-${index + 1}>>`);
  const assets = Object.fromEntries(
    images.map((url, index) => {
      const { mediaType, base64 } = inlineImage(url);
      const format = mediaType === "image/png" ? "png" : "jpeg";
      return [refs[index], { type: "image", format, data_base64: base64 }];
    }),
  );
  const state =
    typeof input.state === "string"
      ? [input.state, ...refs].filter((part) => part.length > 0).join("\n\n")
      : { ...input.state, images: refs };
  return { ...plainBody(input), state, assets };
}

/** Baseten reads images only inside a conversation state: one user message, text then images. */
function basetenBody(input: NativeBodyInput): Record<string, unknown> {
  const { images } = input.options;
  if (images === undefined) return plainBody(input);
  const text = typeof input.state === "string" ? input.state : JSON.stringify(input.state, null, 2);
  const content = [
    ...(text.length > 0 ? [{ type: "text", text }] : []),
    ...images.map((url) => ({ type: "image_url", image_url: { url } })),
  ];
  return { ...plainBody(input), state: { messages: [{ role: "user", content }] } };
}

/** Perplexity reads images as `image_url` parts of an array state, after the text. */
function perplexityBody(input: NativeBodyInput): Record<string, unknown> {
  const { images } = input.options;
  if (images === undefined) return plainBody(input);
  const parts = images.map((url) => ({ type: "image_url", image_url: { url } }));
  return { ...plainBody(input), state: [input.state, ...parts] };
}

/** HeyGen takes images as named `assets`, read before the state. */
function heygenBody(input: NativeBodyInput): Record<string, unknown> {
  const { images } = input.options;
  if (images === undefined) return plainBody(input);
  const named = Object.fromEntries(
    images.map((url, index) => {
      const { mediaType, base64 } = inlineImage(url);
      return [`image_${index + 1}`, { type: "base64", media_type: mediaType, data: base64 }];
    }),
  );
  return { ...plainBody(input), assets: { images: named } };
}

/** Parallel names its model `mode`, and reads no images. */
function parallelBody(input: NativeBodyInput): Record<string, unknown> {
  return { mode: input.model, state: input.state, questions: input.questions };
}

/**
 * ScaleDown's state is `{ text, document, document_mime_type }`, with one image as the document. A
 * choice needs a description for every option, so a bare label describes itself.
 */
function scaledownBody(input: NativeBodyInput): Record<string, unknown> {
  const questions = Object.fromEntries(
    Object.entries(input.questions).map(([name, wire]) => {
      if (wire.type !== "choice") return [name, wire];
      const criteria = Object.fromEntries(
        Object.entries(wire.criteria as Record<string, string | null>).map(([label, text]) => [
          label,
          text ?? label,
        ]),
      );
      return [name, { ...wire, criteria }];
    }),
  );
  const text = typeof input.state === "string" ? input.state : JSON.stringify(input.state, null, 2);
  const image = input.options.images?.[0];
  const document =
    image === undefined
      ? {}
      : (({ mediaType, base64 }) => ({ document: base64, document_mime_type: mediaType }))(
          inlineImage(image),
        );
  return { model: input.model, state: { text, ...document }, questions };
}

/** The model asked for, where a provider's body does not echo it. */
function withModel(payload: unknown, model: string): unknown {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return payload;
  const body = payload as Record<string, unknown>;
  return typeof body.model === "string" ? body : { ...body, model };
}

/** An environment variable, with an empty value read as unset. */
export function nonEmptyEnv(name: string): string | undefined {
  const value = process.env[name];
  return value === undefined || value === "" ? undefined : value;
}

function vertexEndpoint(options: NativeDecisionOptions): string {
  const location = options.location ?? nonEmptyEnv("GOOGLE_VERTEX_LOCATION") ?? "global";
  const project = options.project ?? nonEmptyEnv("GOOGLE_VERTEX_PROJECT");
  const host =
    location === "global"
      ? "aiplatform.googleapis.com"
      : `aiplatform.${location}.rep.googleapis.com`;
  const base = options.baseUrl ?? `https://${host}/v1beta1`;
  return `${base.replace(/\/+$/, "")}/projects/${project}/locations/${location}/decisions`;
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
  // TypeSafe's API docs and the AI SDK's TypeSafe provider, read 2026-12-20: `POST /v1/systemone`, the reference System One wire;
  // choice 1 to 255 options, score 1 to 10 levels, values rounded to 2 decimals, `confidence` on
  // choices and scores. Images (PNG or JPEG) go in `assets` and need the
  // `TypeSafe-Danger-Zone-Images` header; a box always comes back, found or not. The docs give no
  // question or image count: 128 questions and 8 images are this SDK's bounds.
  typesafe: {
    dialect: {
      displayName: "TypeSafe",
      positionField: "score",
      requireConfidence: true,
      readBooleanConfidence: false,
      maxQuestions: 128,
      maxOptions: 255,
      maxLevels: 10,
      box: true,
    },
    defaultBaseUrl: "https://api.typesafe.ai/v1",
    defaultModel: "jev-latest",
    apiKeyVariables: ["TYPESAFE_AI_API_KEY"],
    authHeaders: bearer,
    images: { field: "images", limit: 8, pattern: PNG_JPEG, kinds: "PNG or JPEG" },
    encodeBody: typesafeBody,
    extraHeaders: (options) => ({
      ...(options.images !== undefined ? { "TypeSafe-Danger-Zone-Images": "true" } : {}),
      ...(options.longContext === true ? { "TypeSafe-Danger-Zone-Long-Context": "true" } : {}),
    }),
  },
  // Baseten's decision-model docs and the AI SDK's Baseten provider, read 2026-12-20: `POST /v1/systemone` on
  // `inference.baseten.co`; choice 1 to 255, score 1 to 10, at most 512 options over the whole
  // request (a boolean counts 2); images only inside a conversation state, at most 16. The docs
  // give no question count: 128 is this SDK's bound.
  baseten: {
    dialect: {
      displayName: "Baseten",
      positionField: "score",
      requireConfidence: false,
      readBooleanConfidence: false,
      maxQuestions: 128,
      maxOptions: 255,
      maxLevels: 10,
    },
    defaultBaseUrl: "https://inference.baseten.co/v1",
    defaultModel: "decision-models/baseten-bison-latest",
    apiKeyVariables: ["BASETEN_API_KEY"],
    authHeaders: bearer,
    images: { field: "images", limit: 16, pattern: PNG_JPEG_WEBP, kinds: "PNG, JPEG or WebP" },
    encodeBody: basetenBody,
  },
  // Perplexity's Decisions quickstart and the AI SDK's Perplexity provider, read 2026-12-20: `POST /v1/decisions`, System One
  // questions and answers; 1 to 128 questions, choice up to 255, score up to 10, 8 images as
  // `image_url` parts of an array state. The 128, 255 and 10 are the AI SDK's: the quickstart
  // states none.
  perplexity: {
    dialect: {
      displayName: "Perplexity",
      positionField: "score",
      requireConfidence: false,
      readBooleanConfidence: false,
      maxQuestions: 128,
      maxOptions: 255,
      maxLevels: 10,
    },
    defaultBaseUrl: "https://api.perplexity.ai/v1",
    defaultModel: "pplx-decider-latest",
    apiKeyVariables: ["PERPLEXITY_API_KEY"],
    authHeaders: bearer,
    images: { field: "images", limit: 8, pattern: PNG_JPEG_WEBP, kinds: "PNG, JPEG or WebP" },
    encodeBody: perplexityBody,
    path: "/decisions",
  },
  // HeyGen's Decisions docs and the AI SDK's HeyGen provider, read 2026-12-20: `POST /v3/models/decisions` with
  // `X-Api-Key`; the answers come inside `data`; 1 to 400 questions, choice up to 255, score up to
  // 10, up to 100 images (JPEG, PNG or WebP) as named assets, a 32 MiB body.
  heygen: {
    dialect: {
      displayName: "HeyGen",
      positionField: "score",
      requireConfidence: false,
      readBooleanConfidence: false,
      maxQuestions: 400,
      bodyLimit: { bytes: 32 * MIB, inclusive: true },
      maxOptions: 255,
      maxLevels: 10,
    },
    defaultBaseUrl: "https://api.heygen.com/v3",
    defaultModel: "heygen-decision-1-turbo",
    apiKeyVariables: ["HEYGEN_API_KEY"],
    authHeaders: apiKeyHeader,
    images: { field: "images", limit: 100, pattern: PNG_JPEG_WEBP, kinds: "PNG, JPEG or WebP" },
    encodeBody: heygenBody,
    path: "/models/decisions",
    decodePayload: (payload) =>
      typeof payload === "object" && payload !== null && "data" in payload
        ? (payload as { data: unknown }).data
        : payload,
  },
  // Parallel's Decisions docs and the AI SDK's Parallel provider, read 2026-12-20: `POST /v1/decisions` with `x-api-key`,
  // the model named `mode` (only `fast`), web-grounded, no images; 1 to 100 questions, choice 2 to
  // 255, score 2 to 10. The answer echoes `mode`, not `model`.
  parallel: {
    dialect: {
      displayName: "Parallel",
      positionField: "score",
      requireConfidence: false,
      readBooleanConfidence: false,
      maxQuestions: 100,
      maxOptions: 255,
      maxLevels: 10,
    },
    defaultBaseUrl: "https://api.parallel.ai/v1",
    defaultModel: "fast",
    apiKeyVariables: ["PARALLEL_API_KEY"],
    authHeaders: apiKeyHeader,
    encodeBody: parallelBody,
    path: "/decisions",
    decodePayload: (payload, { model }) => withModel(payload, model),
  },
  // ScaleDown's classify docs and the AI SDK's ScaleDown provider, read 2026-12-20: `POST /v1/scaledown` with `x-api-key`;
  // the host is `api.scaledown.ai` (the AI SDK uses `.xyz`; the docs win); model `classify-1`; one
  // document (JPEG or PNG here) beside the text; a boolean takes no criteria; score 2 to 10. The
  // docs give no question or option count: 128 and 255 are this SDK's bounds.
  scaledown: {
    dialect: {
      displayName: "ScaleDown",
      positionField: "score",
      requireConfidence: false,
      readBooleanConfidence: false,
      maxQuestions: 128,
      maxOptions: 255,
      maxLevels: 10,
    },
    defaultBaseUrl: "https://api.scaledown.ai/v1",
    defaultModel: "classify-1",
    apiKeyVariables: ["SCALEDOWN_API_KEY"],
    authHeaders: apiKeyHeader,
    images: { field: "images", limit: 1, pattern: PNG_JPEG, kinds: "PNG or JPEG" },
    encodeBody: scaledownBody,
    path: "/scaledown",
    decodePayload: (payload, { model }) => withModel(payload, model),
  },
  // https://developers.openai.com/api/reference/go/resources/decisions/index.md, read 2026-12-20:
  // `POST /v1/decisions`, model `gpt-6-luna`; 1 to 400 questions, score 2 to 10 levels, images as
  // data URLs (PNG, JPEG, WebP or GIF); values rounded to 2 decimals. OpenAI states no option or
  // image count: 255 options and 128 images are the AI Gateway's documented limits for this wire.
  openai: {
    dialect: {
      displayName: "OpenAI",
      positionField: "score",
      requireConfidence: false,
      readBooleanConfidence: false,
      maxQuestions: 400,
      maxOptions: 255,
      maxLevels: 10,
    },
    defaultBaseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-6-luna",
    apiKeyVariables: ["OPENAI_API_KEY"],
    authHeaders: bearer,
    images: {
      field: "images",
      limit: 128,
      pattern: PNG_JPEG_WEBP_GIF,
      kinds: "PNG, JPEG, WebP or GIF",
    },
    encodeBody: (input) => openAiDecisionsBody({ ...input, ...imagesOf(input) }),
    path: "/decisions",
    decodePayload: (payload) => fromOpenAiDecisions(payload),
  },
  // https://vercel.com/docs/ai-gateway/modalities/decision, read 2026-12-20: the OpenAI Decisions
  // wire at `POST /v1/decisions`, any decision model of the Gateway by slug, at most 128 images
  // (base64 data URLs only).
  gateway: {
    dialect: {
      displayName: "AI Gateway",
      positionField: "score",
      requireConfidence: false,
      readBooleanConfidence: false,
      maxQuestions: 400,
      maxOptions: 255,
      maxLevels: 10,
    },
    defaultBaseUrl: "https://ai-gateway.vercel.sh/v1",
    defaultModel: "openai/gpt-6-luna-decisions",
    apiKeyVariables: ["AI_GATEWAY_API_KEY"],
    authHeaders: bearer,
    images: {
      field: "images",
      limit: 128,
      pattern: PNG_JPEG_WEBP_GIF,
      kinds: "PNG, JPEG, WebP or GIF",
    },
    encodeBody: (input) => openAiDecisionsBody({ ...input, ...imagesOf(input) }),
    path: "/decisions",
    decodePayload: (payload) => fromOpenAiDecisions(payload),
  },
  // Google's Gemini Decisions docs and the AI SDK's Google provider, read 2026-12-20: `POST /v1beta/decisions`
  // with `x-goog-api-key`; 1 to 1000 questions, choice 2 to 255, score 2 to 255 levels; the state
  // as `input` blocks; no model echoed. The docs set no image count: 128 is this SDK's bound.
  google: {
    dialect: {
      displayName: "Google",
      positionField: "score",
      requireConfidence: false,
      readBooleanConfidence: true,
      maxQuestions: 1000,
      maxOptions: 255,
      maxLevels: 255,
    },
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    defaultModel: "gemini-decision-2",
    apiKeyVariables: ["GOOGLE_GENERATIVE_AI_API_KEY", "GEMINI_API_KEY"],
    authHeaders: (apiKey) => ({ "x-goog-api-key": apiKey }),
    images: { field: "images", limit: 128, pattern: PNG_JPEG_WEBP, kinds: "PNG, JPEG or WebP" },
    encodeBody: (input) => googleDecisionsBody({ ...input, ...imagesOf(input) }),
    path: "/decisions",
    decodePayload: (payload, { model, names }) => fromGoogleDecisions(payload, model, names),
  },
  // Vertex AI serves the Gemini Decisions wire at
  // `/v1beta1/projects/<project>/locations/<global|us|eu>/decisions`, with an OAuth access token
  // (API keys are refused for decisions). The token is the caller's: pass it as `apiKey`, or set
  // `GOOGLE_VERTEX_ACCESS_TOKEN`.
  vertex: {
    dialect: {
      displayName: "Vertex AI",
      positionField: "score",
      requireConfidence: false,
      readBooleanConfidence: true,
      maxQuestions: 1000,
      maxOptions: 255,
      maxLevels: 255,
    },
    defaultBaseUrl: "https://aiplatform.googleapis.com/v1beta1",
    defaultModel: "gemini-decision-2",
    apiKeyVariables: ["GOOGLE_VERTEX_ACCESS_TOKEN"],
    authHeaders: bearer,
    images: { field: "images", limit: 128, pattern: PNG_JPEG_WEBP, kinds: "PNG, JPEG or WebP" },
    encodeBody: (input) => googleDecisionsBody({ ...input, ...imagesOf(input) }),
    endpointFor: vertexEndpoint,
    decodePayload: (payload, { model, names }) => fromGoogleDecisions(payload, model, names),
  },
};

function imagesOf(input: NativeBodyInput): { images?: readonly string[] } {
  const { images } = input.options;
  return images === undefined ? {} : { images };
}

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
