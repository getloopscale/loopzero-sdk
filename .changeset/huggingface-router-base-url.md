---
"loopzero-sdk": patch
---

The `huggingface` route now sends requests to `https://router.huggingface.co/v1`, the OpenAI-compatible base URL Hugging Face documents. The old host, `api-inference.huggingface.co`, no longer resolves, so every `huggingface/<model>` turn failed with `fetch failed` (#3).

An HTTP 402 from an OpenAI-compatible provider now fails with the code `<provider>_quota_exceeded` instead of `<provider>_unknown`, and the message carries the provider's reason when the body's `error` is a plain string, as Hugging Face sends it: `huggingface API error: quota_exceeded (HTTP 402): Purchase pre-paid credits to continue using Inference Providers. ...`. The error is still not retryable.
