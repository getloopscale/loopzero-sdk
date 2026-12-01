---
"loopzero-sdk-tools": minor
---

Add GitHub commit, Actions and checks tools, and file reads on the Hugging Face Hub.

- `loopzero-sdk-tools/github` adds `createGithubCommitsTool` (`github_commits`: list history by ref, path, author and date, or read one commit with its changed files and optional diff hunks), `createGithubActionsTool` (`github_actions`: list workflow runs, list a run's jobs with their failed steps, read the end of a completed job's log with its `##[error]` lines) and `createGithubChecksTool` (`github_checks`: every check run and commit status of a pull request's head or of a ref, with one overall state). `createGithubTools` now returns all five GitHub tools.
- Reading a job log needs a token, even on a public repository. The log is fetched from GitHub's signed storage URL without the token, and that URL never appears in a result or an error.
- `huggingface_read` takes `path` to return one file of a model, dataset or Space as text. A file kept in LFS comes back as `lfs_pointer: true` with its size.
