---
"loopzero-sdk": patch
---

A model can see the image a tool answers with on the OpenAI Responses API, which a ChatGPT plan uses too, and on chat completions when the model catalog says it takes images. Before, a screenshot from an MCP server became a line of text and an image from any other tool, such as `view_image`, ended the run. A model known to take text only keeps that behavior, and so does one the catalog does not know on chat completions.
