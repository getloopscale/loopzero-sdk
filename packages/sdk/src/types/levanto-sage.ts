/**
 * Owner: `src/` (1 of 1 importers). Derived from the import graph, not declared —
 * `tests/lint/types-name-their-owner.test.ts` re-derives it.
 *
 * Types for the decisions only Levanto's own endpoint, Sage's `POST /decide`, answers: ranking a
 * list (`sortLevantoItems`) and a verdict per tag (`tagLevantoContent`). Runtime lives in
 * `levanto-sage.ts`; yes/no, choice and score questions about an image go through
 * `evaluateNativeDecision` with `provider: "levanto"`.
 *
 * Sources, read 2026-12-07: https://docs.levanto.ai/decision-model/sort.md, `tags.md`, `images.md`
 * and `limits.md`.
 */

/** Options for `sortLevantoItems` and `tagLevantoContent`. @public */
export interface LevantoSageOptions {
  /** The API key. Absent: `LEVANTO_API_KEY`. */
  apiKey?: string;
  /**
   * Where Sage listens; the request goes to `<baseUrl>/decide`. Default `https://api.levanto.ai`.
   * A trailing `/v1`, the System One prefix, is dropped, so the `baseUrl` given to
   * `evaluateNativeDecision` works here too.
   */
  baseUrl?: string;
  /** Sage's reasoning pass, `off` (Levanto's default), `auto` or `on`. */
  reasoning?: "off" | "auto" | "on";
  /** Milliseconds before the request is abandoned. Default 30000, max 600000. */
  timeoutMs?: number;
  /** Cancels the request; the promise rejects with `NativeDecisionError` (`cancelled`). */
  signal?: AbortSignal;
  /** Fetch implementation. Default the global `fetch`. */
  fetch?: typeof fetch;
}

/** A list for Sage to rank. @public */
export interface LevantoSortQuestion {
  /** The order wanted, e.g. "Most urgent first". */
  instructions: string;
  /** From 2 to 120 items, each id to its text. The ids come back in `order`. */
  items: Readonly<Record<string, string>>;
}

/** Sage's ranking of a list. @public */
export interface LevantoSortResult {
  /** Every item id once, first first. */
  order: string[];
  /** How far to trust the whole order, from 0 to 1, or `null` when Sage gives none. */
  confidence: number | null;
  /** The model that answered, as Sage reported it. */
  model: string;
  /** Tokens Sage billed, when it reports them. */
  usage?: { inputTokens: number; outputTokens: number };
}

/**
 * Content for Sage to label. Give `content`, `image`, or both: with an image, `content` is the
 * text that goes with it, such as the ticket a screenshot belongs to.
 *
 * @public
 */
export interface LevantoTagsQuestion {
  /** The rule for when a tag applies. Absent: Sage asks which tags apply. */
  instructions?: string;
  /** The text to label, or the text that goes with `image`. */
  content?: string;
  /** An image to label, as a base64 `data:` URL of PNG, JPEG or WebP. */
  image?: string;
  /**
   * From 1 to 120 tags. As a record, each id maps to the name Sage reads, such as
   * `"promotion: advertises the poster's own product"`, or to `null`; as an array, the ids are
   * the names.
   */
  tags: Readonly<Record<string, string | null>> | readonly string[];
}

/** Sage's verdict on one tag. @public */
export interface LevantoTagVerdict {
  /** Calibrated probability that the tag applies, from 0 to 1. */
  probability: number;
  /**
   * Sage's verdict: `true`, `false`, or `null` when it is too close to call. On an image, never
   * `null`. Levanto advises not to read `null` as `false`.
   */
  applies: boolean | null;
}

/** Sage's verdict on every tag. @public */
export interface LevantoTagsResult {
  /** One verdict per tag id sent. */
  tags: Record<string, LevantoTagVerdict>;
  /** The model that answered, as Sage reported it. */
  model: string;
  /** Tokens Sage billed, image tokens included, when it reports them. */
  usage?: { inputTokens: number; outputTokens: number };
}
