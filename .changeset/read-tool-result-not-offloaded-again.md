---
"loopzero-sdk": patch
---

`read_tool_result` returns the slice it was asked for even when the slice is as long as the offload limit allows. Its header pushed the result past `maxChars`, so the read was offloaded again and the model got a preview in its place; with a `maxChars` under 20,000 the default read never worked. A result of text and image blocks over the limit now has its text offloaded and keeps its images, where it used to reach the model whole (#233).
