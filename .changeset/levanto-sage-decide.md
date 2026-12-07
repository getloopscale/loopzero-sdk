---
"loopzero-sdk": minor
---

Levanto's Sage `/decide` endpoint, which answers what its System One endpoint cannot:

- `sortLevantoItems({ instructions, items })` ranks 2 to 120 items and returns every id once in `order`, with Sage's `confidence` in the whole order.
- `tagLevantoContent({ instructions, content, image, tags })` gives a verdict per tag, `probability` and `applies` (`true`, `false` or `null`), on text, an image, or an image with its text.
- `evaluateNativeDecision` and `evaluateNativeDecisions` with `provider: "levanto"` take one image: each question goes alone to `/decide` with the image as content and the `context` as its text. Before, images with Levanto were refused.

An image is checked against Sage's documented limits before the request (PNG, JPEG or WebP, at most 4 MiB decoded, a longest edge of 8192 pixels, 4096 x 4096 pixels in all), and a choice about an image takes at most 20 options. Failures reject with `NativeDecisionError` (`provider: "levanto"`). New types: `LevantoSageOptions`, `LevantoSortQuestion`, `LevantoSortResult`, `LevantoTagsQuestion`, `LevantoTagsResult` and `LevantoTagVerdict`.
