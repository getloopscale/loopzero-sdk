---
'loopzero-sdk': patch
---

`Agent.create` refuses a key in `providers.apiKeys` whose shape does not match the provider it is filed under, with `malformed_api_key`. An OpenRouter key in the `anthropic` pool passed the check, because it was judged by its own prefix, and the run then sent it to Anthropic. The top-level `apiKey` still routes by its prefix, so an OpenRouter key there keeps reaching OpenRouter. (#183)
