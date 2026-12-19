---
"loopzero-sdk": minor
---

`ProviderProfile` gains `reasoningSummaries`. On a `responses_api` profile that sets it, a request with a reasoning effort also sends `reasoning.summary: "auto"`, and the summaries the provider streams arrive as thinking events. The builtin `openai-chatgpt` profile sets it, so a run on a ChatGPT login now shows the model's reasoning; before, it showed none at any effort. Other profiles send the request they sent before ([#181](https://github.com/getloopscale/loopzero-sdk/issues/181)).
