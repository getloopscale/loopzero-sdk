---
"loopzero-sdk": patch
---

`evaluateLiquidDecision` and `evaluateLiquidDecisions` refuse, before any request, images that Liquid documents it will refuse: one whose longer side is more than 100 times the shorter, or a set that covers more than 10,000 patches of 32 x 32 pixels. They also refuse image bytes that are not a readable PNG, JPEG or WebP. Each case rejects with `DecisionRequestError` naming the image and the limit, where Liquid answered `422` before.
