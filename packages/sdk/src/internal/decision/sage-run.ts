/**
 * The I/O half of Levanto's `POST /decide` (`sage-codec.ts` holds the wire): resolving the key
 * and the endpoint, checking an image against Sage's limits before any request, one request, and
 * reading its envelope. Failures are `NativeDecisionError`s with `provider: "levanto"`, like those
 * of Levanto's System One endpoint, so a caller catches one error type for both.
 *
 * Internal module, not part of the public API.
 */

import { NativeDecisionError } from "../../native-decision-errors.js";
import { trimTrailingSlashes } from "../trim-trailing-slashes.js";
import { imageDimensions } from "./image-dimensions.js";
import { readSageEnvelope, SAGE_LIMITS, type SageContent, type SageMeta } from "./sage-codec.js";
import { callSettings, resolveDecisionApiKey, sharedOptionsProblem } from "./system-one-options.js";
import {
  type DecisionHttpCall,
  postDecision,
  safeBody,
  systemOneFailure,
} from "./system-one-transport.js";

const DEFAULT_ROOT = "https://api.levanto.ai";
const IMAGE_URL = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const REASONING_MODES = new Set(["off", "auto", "on"]);

/** The options every `/decide` request reads. */
export interface SageRequestOptions {
  apiKey?: string;
  baseUrl?: string;
  reasoning?: "off" | "auto" | "on";
  timeoutMs?: number;
  signal?: AbortSignal;
  fetch?: typeof fetch;
}

/** One evaluation's `/decide` call: the HTTP call, plus the reasoning every request sends. */
export interface SageCall extends DecisionHttpCall {
  reasoning?: "off" | "auto" | "on";
}

/** What is wrong with `options`, or `undefined`. */
export function sageOptionsProblem(options: SageRequestOptions): string | undefined {
  if (typeof options !== "object" || options === null) return "options are required";
  const { reasoning } = options;
  if (reasoning !== undefined && !REASONING_MODES.has(reasoning)) {
    return 'reasoning must be "off", "auto" or "on"';
  }
  return sharedOptionsProblem(options);
}

/** What in `image` Sage documents it refuses, or `undefined`. `field` names it in the message. */
export function sageImageProblem(image: unknown, field: string): string | undefined {
  if (typeof image !== "string" || !IMAGE_URL.test(image)) {
    return `${field} is not a base64 data URL of PNG, JPEG or WebP`;
  }
  const bytes = Buffer.from(image.slice(image.indexOf(",") + 1), "base64");
  if (bytes.length > SAGE_LIMITS.imageBytes) {
    return `${field} is ${bytes.length} bytes decoded; Levanto takes at most ${SAGE_LIMITS.imageBytes}`;
  }
  const size = imageDimensions(bytes);
  if (size === undefined) return `${field} is not a readable PNG, JPEG or WebP`;
  const { width, height } = size;
  if (Math.max(width, height) > SAGE_LIMITS.imageLongestEdge) {
    return `${field} is ${width} x ${height} pixels; Levanto takes a longest edge of at most ${SAGE_LIMITS.imageLongestEdge}`;
  }
  if (width * height > SAGE_LIMITS.imagePixels) {
    return `${field} is ${width} x ${height} pixels; Levanto takes at most 4096 x 4096 in total`;
  }
  return undefined;
}

/**
 * The `/decide` URL under `baseUrl`. Sage serves `/decide` at the root of the host that serves
 * `/v1/systemone`, so a trailing `/v1`, the System One prefix, is dropped.
 */
function decideEndpoint(baseUrl: string | undefined): string {
  return `${trimTrailingSlashes(baseUrl ?? DEFAULT_ROOT).replace(/\/v1$/, "")}/decide`;
}

/** Resolve the key and the endpoint; throws `AuthenticationError` when no key is set. */
export function sageCall(options: SageRequestOptions, model: string): SageCall {
  const apiKey = resolveDecisionApiKey({
    apiKey: options.apiKey,
    variables: ["LEVANTO_API_KEY"],
    label: "levanto decision",
    code: "native_decision_missing_api_key",
  });
  const { timeoutMs, signal, fetch } = callSettings(options);
  return {
    endpoint: decideEndpoint(options.baseUrl),
    model,
    headers: { authorization: `Bearer ${apiKey}` },
    secret: apiKey,
    timeoutMs,
    ...(signal !== undefined ? { signal } : {}),
    ...(fetch !== undefined ? { fetch } : {}),
    ...(options.reasoning !== undefined ? { reasoning: options.reasoning } : {}),
    fail: (failure) => new NativeDecisionError({ ...failure, provider: "levanto" }),
  };
}

/**
 * One `/decide` request. Resolves with the response's `result` and meta, or rejects with a
 * `NativeDecisionError` when the request fails or the body is not a `kind` response; `read` turns
 * the result into the caller's value, or says what in it is not the documented shape.
 */
export async function askSage<T>(
  call: SageCall,
  request: { content: SageContent; question: Record<string, unknown>; kind: string },
  read: (result: Record<string, unknown>) => { ok: true; value: T } | { ok: false; detail: string },
): Promise<{ value: T; meta: SageMeta }> {
  const body = JSON.stringify({
    content: request.content,
    question: request.question,
    ...(call.reasoning !== undefined ? { reasoning: call.reasoning } : {}),
  });
  const { status, text, json } = await postDecision(call, body);
  const envelope = readSageEnvelope(json, request.kind);
  const value = envelope.ok ? read(envelope.value.result) : envelope;
  if (!envelope.ok || !value.ok) {
    const detail = (value as { detail: string }).detail;
    const failure = { reason: "invalid_response" as const, detail, statusCode: status };
    throw systemOneFailure(call, { ...failure, body: safeBody(call, text) });
  }
  return { value: value.value, meta: envelope.value.meta };
}
