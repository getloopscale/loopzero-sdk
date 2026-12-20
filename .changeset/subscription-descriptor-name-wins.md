---
'loopzero-sdk': patch
---

A subscription whose descriptor declares a `name` is served under that name. `scanSubscriptions` imports each file and writes the declared name to the manifest, falling back to the file path only when the descriptor declares none, and `mountSubscriptions` registers a descriptor under its declared name even when the manifest names it otherwise. Before, `name: "ticker"` in `prices.mjs` was registered as `prices`, and a client asking for `ticker` got HTTP 400. A declared name that is not a non-empty string is refused with `subscription_descriptor_invalid`. (#123)
