---
"loopzero-sdk": patch
---

A Responses request whose reasoning effort the model does not offer now answers instead of failing. When the provider refuses `reasoning.effort` with `unsupported_value` and lists the efforts the model offers, as the ChatGPT backend does for `minimal` on `gpt-5.6-luna`, the transport sends the request once more with the nearest offered effort on the scale `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, the higher one on a tie, and keeps that choice for later rounds of the same client. The substitution is reported once on the diagnostics channel. Any other refusal fails as before ([#180](https://github.com/getloopscale/loopzero-sdk/issues/180)).
