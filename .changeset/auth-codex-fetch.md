---
"loopzero-sdk": minor
---

`loopzero-sdk/auth` exports `codexFetch` and `CHATGPT_CODEX_BASE_URL` (`https://chatgpt.com/backend-api/codex`). An app signed in with the ChatGPT subscription can call the Codex backend with a tool the agent runner does not expose, such as `web_search`, without copying the SDK's OAuth settings: `codexFetch()` reads the stored `openai` credential, refreshes it when needed, and sets the bearer and `ChatGPT-Account-Id` headers on each request.

```ts
import { CHATGPT_CODEX_BASE_URL, codexFetch } from "loopzero-sdk/auth";

const res = await codexFetch()(`${CHATGPT_CODEX_BASE_URL}/responses`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ model: "gpt-5.5", input: "...", tools: [{ type: "web_search" }], stream: true }),
});
```
