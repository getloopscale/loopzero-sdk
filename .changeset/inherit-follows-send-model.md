---
'loopzero-sdk': patch
---

A delegated role declared with `model: "inherit"` now runs on the model of the parent's run, including a model chosen with `send(..., { model })`. Before, the child ran on the model given to `Agent.create` even when the send had switched the parent to another one. (#118)
