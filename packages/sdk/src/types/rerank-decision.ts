/**
 * Owner: `src/` (1 of 2 importers, `rerank-decision.ts`; the other is `internal/decision/`).
 * Derived from the import graph, not declared — `tests/lint/types-name-their-owner.test.ts`
 * re-derives it.
 *
 * Types for answering decision questions with a reranker: a server that scores how relevant each
 * of several documents is to one query, behind `<baseUrl>/rerank`. Runtime lives in
 * `rerank-decision.ts`.
 */

import type { BooleanDecisionQuestion, ChoiceDecisionQuestion, DecisionValue } from "./decision.js";

/**
 * The wire shape of the `/rerank` endpoint, chosen by the caller (never guessed from a failure):
 * - `"tei"`: Hugging Face Text Embeddings Inference. Sends `{ query, texts, raw_scores: false }`,
 *   reads a bare array of `{ index, score }`. TEI serves one model, so no `model` is sent.
 * - `"cohere"`: the shape Cohere (`https://api.cohere.com/v2`), Jina (`https://api.jina.ai/v1`),
 *   Voyage (`https://api.voyageai.com/v1`) and Infinity share. Sends `{ model, query, documents }`,
 *   reads `results[]` (Cohere, Jina, Infinity) or `data[]` (Voyage) of `{ index, relevance_score }`.
 *
 * @public
 */
export type RerankProtocol = "tei" | "cohere";

/**
 * The questions a reranker can answer. A score question has no closed set of documents to rank,
 * so it is left out here and refused at run time with `RerankUnsupportedQuestionError`.
 *
 * @public
 */
export type RerankDecisionQuestion = BooleanDecisionQuestion | ChoiceDecisionQuestion<string>;

/** Options for `evaluateRerankDecision`. @public */
export interface RerankDecisionOptions {
  /** Wire shape of the endpoint. Required: the two shapes are not interchangeable. */
  protocol: RerankProtocol;
  /**
   * Base URL; the request goes to `<baseUrl>/rerank`. Examples: `http://127.0.0.1:8080` (TEI),
   * `https://api.cohere.com/v2`, `https://api.jina.ai/v1`, `https://api.voyageai.com/v1`.
   */
  baseUrl: string;
  /** Model the server should use. Required for `"cohere"`; with `"tei"`, only reported back. */
  model?: string;
  /** Sent as `Authorization: Bearer <apiKey>`. Absent: no header (a local server). */
  apiKey?: string;
  /**
   * Smallest relevance score that answers `true` to a boolean question. Required for boolean
   * questions, from 0 to 1 exclusive: reranker scores are not calibrated and each model has its
   * own scale, so no default would mean the same thing on two models.
   */
  booleanThreshold?: number;
  /** Milliseconds before the request is abandoned with `rerank_timeout`. Default 30000, max 600000. */
  timeoutMs?: number;
  /** Cancels the request; the promise rejects with `RerankBackendError` (`rerank_cancelled`). */
  signal?: AbortSignal;
  /** Fetch implementation. Default the global `fetch`. */
  fetch?: typeof fetch;
}

/**
 * A reranker's answer to a decision question.
 *
 * It carries the raw relevance scores and no `confidence`. The scores are each document's own
 * relevance to the query (a sigmoid over the model's logit for TEI with `raw_scores: false`, and
 * the provider's `relevance_score` otherwise), computed independently: they do not sum to 1 over
 * the options, and they are not calibrated (a model trained with a listwise loss puts an obviously
 * right option at 0.002 as readily as at 0.9, observed on `BAAI/bge-reranker-base` 2026-12-01).
 * Dividing them by their sum, or a softmax over them, would invent a distribution the model never
 * produced, so none is computed.
 *
 * @public
 */
export interface RerankDecisionResult<Q extends RerankDecisionQuestion = RerankDecisionQuestion> {
  /** The kind the question declared. */
  kind: Q["kind"];
  /** The answer: the best-scored option label, or whether the score reached the threshold. */
  value: DecisionValue<Q>;
  /** The scores behind the answer, in words. */
  reason: string;
  /** `RerankDecisionOptions.model`, or `null` when none was given (TEI). */
  model: string | null;
  /** The wire shape used. */
  protocol: RerankProtocol;
  /**
   * Raw relevance score per option label for a choice; `{ relevance }` for a boolean. Each in
   * 0..1, not normalized.
   */
  scores: Record<string, number>;
  /** The threshold a boolean answer was compared with. Absent for a choice. */
  booleanThreshold?: number;
}

/**
 * Why a decision question cannot go to a reranker:
 * - `score_question`: a score has no set of documents to rank;
 * - `choice_instructions`: a reranker cannot follow instructions, and dropping them would answer
 *   a different question than the one asked.
 *
 * @public
 */
export type RerankUnsupportedReason = "score_question" | "choice_instructions";

/**
 * Why a rerank request failed:
 * - `http_status`: the server answered with a non-2xx status (`statusCode`, `body`);
 * - `timeout`: no full response within `timeoutMs`;
 * - `network`: the request did not reach the server or the connection broke;
 * - `invalid_response`: the body is not the protocol's shape, misses or repeats a document, or has
 *   a score outside 0..1 (a server returning raw logits);
 * - `cancelled`: the caller's signal aborted the request.
 *
 * @public
 */
export type RerankFailureReason =
  | "http_status"
  | "timeout"
  | "network"
  | "invalid_response"
  | "cancelled";

/**
 * What a failed rerank request carries into `RerankBackendError`: why it failed, where it was sent,
 * in which wire shape, and what the server said when it said anything.
 *
 * @public
 */
export interface RerankBackendFailure {
  /** Why the request failed. */
  reason: RerankFailureReason;
  /** The full `/rerank` URL the request went to. */
  endpoint: string;
  /** The wire shape the request used. */
  protocol: RerankProtocol;
  /** A one-line description of the failure. */
  detail: string;
  /** The HTTP status, when the server answered. */
  statusCode?: number;
  /** The start of the server's response body, when there was one. */
  body?: string;
  /** The underlying error (a fetch rejection, a JSON parse error, the abort reason). */
  cause?: unknown;
}
