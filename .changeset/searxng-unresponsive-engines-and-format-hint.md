---
"loopzero-sdk-tools": patch
---

`createSearxngWebSearchAdapter` now rejects an answer that has no results and lists `unresponsive_engines`, with a message naming each engine and its reason (`searxng_search_failed: no results and unresponsive engines: google cse (timeout)`). Before, that answer resolved to `[]`, so `web_search` told the model the search ran and found nothing when the engines had timed out or been blocked. An HTTP 403 now says the instance may not enable the json format and that `json` goes in `search.formats` of its `settings.yml`, since that is the 403 a default SearXNG install returns.
