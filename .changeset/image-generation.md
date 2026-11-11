---
'@getloopscale/loopzero-sdk': minor
'@getloopscale/loopzero-sdk-tools': minor
---

Image generation: `generateImage` (OpenAI-compatible `/images/generations` call) in `@getloopscale/loopzero-sdk`, and the `image_generate` tool (`createImageGenerateTool`) in `@getloopscale/loopzero-sdk-tools`, which writes the image into the workspace and returns its path for `view_image`.

`generateImage` also takes `route: "chatgpt"` to use the ChatGPT-subscription login through the Responses API `image_generation` tool.
