---
"loopzero-sdk": patch
---

A Responses API stream that ends with an `error` event now reports the provider's message and code instead of `responses stream failed`. The Codex backend sends `{ "type": "error", "error": { "message", "code", "headers" } }`, and the stream reader looked for the message elsewhere. The thrown error now carries:

- the provider's text followed by its code, for example `Our servers are currently overloaded. Please try again later. (server_is_overloaded)`;
- `metadata.providerCode` with the provider's own code (new optional field on `ErrorMetadata`, filled by every OpenAI-compatible error whose body has a string `error.code`);
- the status the code stands for: an overload is a retryable `NetworkError` with `statusCode` 503, a rate limit is a `RateLimitError` with 429, and any other in-stream failure stays a 502;
- `metadata.retryAfter` from the `retry-after` header the event carries.
