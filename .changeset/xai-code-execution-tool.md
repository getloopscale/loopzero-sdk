---
"loopzero-sdk-tools": minor
---

Add `loopzero-sdk-tools/xai-code-execution`, which exports `createXaiCodeExecutionTool`. The tool is named `code_execution`. It sends one analysis task to the xAI Responses API with the server-side `code_interpreter` tool, so the Python runs in xAI's sandbox and not on the host. It returns the answer, every interpreter run (code, logs, image URLs) and token and tool-call usage. The xAI API key must be passed in and is never read from the environment, because xAI bills each call. Failures come back as typed results that carry xAI's own error code and message: `unauthorized`, `rate_limited` with `retry_after_seconds`, `invalid_request`, `incomplete_response`, `timeout` and others. Redirects are never followed, so the key cannot leave `api.x.ai`.
