---
"loopzero-sdk": minor
---

Add `evaluateRerankDecision`, which answers boolean and choice decision questions with a reranker behind `<baseUrl>/rerank`.

- `protocol: "tei"` speaks the Hugging Face Text Embeddings Inference shape (`texts`, a bare array of `{ index, score }`). `protocol: "cohere"` speaks the shape Cohere, Jina, Voyage and Infinity share (`model` and `documents`, then `results[]` or `data[]` of `{ index, relevance_score }`).
- A choice question sends its context as the query and one document per option, and the best-scored option wins. A boolean question sends its context as the query and its instructions as the document, and answers `true` when the score reaches `booleanThreshold`, which you set yourself.
- The result carries the raw scores and no `confidence`. Reranker scores are independent and uncalibrated, so they are never normalized into a distribution.
- Score questions and choice questions with instructions fail with `RerankUnsupportedQuestionError` before any request is sent. Failed requests fail with `RerankBackendError`, whose `reason` is `http_status`, `timeout`, `network`, `invalid_response` (including scores outside 0..1) or `cancelled`. Its constructor takes one `RerankBackendFailure` record, also exported.
