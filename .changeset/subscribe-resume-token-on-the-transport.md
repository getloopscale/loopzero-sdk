---
'loopzero-sdk': patch
---

`subscribe()` resumes a reconnect from the last tracked id. It sends that id as the `Last-Event-ID` header over SSE and as `lastEventId` on the WebSocket subscribe frame, which is where the server reads `ctx.lastEventId` from, and it sends the caller's input unchanged. Before, the id was merged into an object input as `input.lastEventId` and dropped for any other input, so `ctx.lastEventId` stayed empty and the handler sent again the events the client already had. A handler that read `input.lastEventId` to resume reads `ctx.lastEventId` now. (#122)
