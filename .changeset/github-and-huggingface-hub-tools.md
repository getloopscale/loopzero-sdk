---
"loopzero-sdk-tools": minor
---

Add read-only GitHub and Hugging Face Hub tools.

- `loopzero-sdk-tools/github` exports `createGithubReadTool` (`github_read`: a file or directory at a ref, or an issue or pull request with its comments and review comments), `createGithubSearchTool` (`github_search`: code, issues and pull requests, or repositories) and `createGithubTools`.
- `loopzero-sdk-tools/huggingface` exports `createHuggingfaceSearchTool` (`huggingface_search`: models, datasets and Spaces), `createHuggingfaceReadTool` (`huggingface_read`: metadata, files and the README card), `createHuggingfacePapersTool` (`huggingface_papers`: daily list, search and one paper) and `createHuggingfaceTools`.
- The token is optional, goes only to `api.github.com` or `huggingface.co`, and is never returned. Requests are built from validated input, redirects are followed only on the same origin, and every response and returned text is bounded. Failures are typed results; `rate_limited` names `reset_at` and `retry_after_seconds` when the service sends them.
