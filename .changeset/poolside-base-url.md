---
"loopzero-sdk": minor
---

`POOLSIDE_BASE_URL` points the `poolside/` provider at a self-managed Poolside deployment (`https://<model-hostname>/v1`, with or without `/v1`), and a model's `url` still outranks it. Poolside's hosted inference takes no new accounts, so a new user has no key for the default endpoint; the default stays because keys issued before still work there. The profile's `signupUrl` moves from the closed sign-up to `https://docs.poolside.ai/api/overview.md`, which lists the access methods.
