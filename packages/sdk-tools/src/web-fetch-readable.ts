/**
 * `loopzero-sdk-tools/web-fetch-readable` — the readable-content extractor for `web_fetch` (OC-63).
 *
 * ```ts
 * import { createWebFetchTool } from "loopzero-sdk-tools";
 * import { createReadableContentExtractor } from "loopzero-sdk-tools/web-fetch-readable";
 *
 * const webFetch = createWebFetchTool({ contentExtractor: createReadableContentExtractor() });
 * ```
 *
 * With it, the model may pass `extract_mode: "markdown" | "text"` and gets the main content of an
 * HTML page (Mozilla Readability over a linkedom DOM, Markdown by turndown) with title, byline, site
 * name, excerpt, publication time and language. Links and images keep absolute URLs, resolved
 * against the page URL after redirects and any `<base href>`.
 *
 * Routing by content type: `text/html` and `application/xhtml+xml` are extracted, and so is a body
 * with no content type (or `application/octet-stream`) that starts like an HTML document. Plain
 * text, Markdown and JSON pass through unchanged (`extractor: "none"`). Anything else, a PDF or an
 * image, is `unsupported_content_type`. The body is decoded with the charset the response declares
 * (header, then `<meta>`), falling back to UTF-8.
 *
 * Kept off the package barrel on purpose: the root `dist/index.js` has a gzip budget
 * (`.bundle-budget.json`), and the three parsing libraries are OPTIONAL peers loaded on the first
 * extraction (`npm install @mozilla/readability linkedom turndown`). Without them an extraction
 * answers `extractor_missing` with that command; a raw fetch never needs them.
 */

import { decodeHtmlBody, extractReadable } from "./internal/readable-content.js";
import type {
  WebFetchContentExtractor,
  WebFetchExtractionRequest,
  WebFetchExtractionResult,
} from "./web-fetch.js";

/** A content type passed through unchanged: it is already readable text. */
const PASSTHROUGH_CONTENT_TYPE =
  /^(text\/plain|text\/markdown|text\/x-markdown|application\/json|application\/[\w.+-]+\+json)$/;
const HTML_CONTENT_TYPE = /^(text\/html|application\/xhtml\+xml)$/;

const NO_READABLE_CONTENT_DETAIL =
  "the page has no main content Readability could find (an empty shell, or content rendered by " +
  'JavaScript); retry with extract_mode "raw" to read the markup';

/** The media type of a `content-type` header, lowercased and without parameters; "" when absent. */
const mediaTypeOf = (contentType: string | undefined): string =>
  (contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";

/** True when a body with no usable `content-type` starts like an HTML document. */
function looksLikeHtml(text: string): boolean {
  return /^\s*(<!--[\s\S]*?-->\s*)*<(!doctype\s+html|html|head|body)[\s>]/i.test(
    text.slice(0, 1024),
  );
}

/** Runs Readability over an HTML body; a page with nothing to extract gets a hint toward `raw`. */
async function extractHtml(
  body: string,
  request: WebFetchExtractionRequest,
): Promise<WebFetchExtractionResult> {
  const outcome = await extractReadable(body, request.url, request.format);
  if (outcome.ok) return { ok: true, extractor: "readability", ...outcome.value };
  if (outcome.error === "no_readable_content") {
    return { ...outcome, detail: NO_READABLE_CONTENT_DETAIL };
  }
  return outcome;
}

/** The refusal for a body the extraction modes cannot read. */
function unsupportedContentType(format: string, mediaType: string): WebFetchExtractionResult {
  const declared =
    mediaType === "" ? "the response declared no content type" : `"${mediaType}" is none of them`;
  return {
    ok: false,
    error: "unsupported_content_type",
    detail: `extract_mode "${format}" reads HTML, plain text, Markdown and JSON; ${declared}`,
  };
}

/**
 * Builds the Readability-based extractor for `createWebFetchTool({ contentExtractor })`. It holds no
 * state; one instance can serve any number of tools.
 */
export function createReadableContentExtractor(): WebFetchContentExtractor {
  return {
    extract: async (request) => {
      const mediaType = mediaTypeOf(request.contentType);
      const body = decodeHtmlBody(request.body, request.contentType);
      const undeclared = mediaType === "" || mediaType === "application/octet-stream";
      if (HTML_CONTENT_TYPE.test(mediaType) || (undeclared && looksLikeHtml(body))) {
        return extractHtml(body, request);
      }
      if (PASSTHROUGH_CONTENT_TYPE.test(mediaType)) {
        return { ok: true, extractor: "none", content: body };
      }
      return unsupportedContentType(request.format, mediaType);
    },
  };
}

export type {
  WebFetchContentExtractor,
  WebFetchExtractFormat,
  WebFetchExtractionErrorCode,
  WebFetchExtractionRequest,
  WebFetchExtractionResult,
} from "./web-fetch.js";
