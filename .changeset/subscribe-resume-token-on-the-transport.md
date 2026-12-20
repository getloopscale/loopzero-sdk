---
'loopzero-sdk': minor
---

`subscribe()` resumes a reconnect from the last tracked id. It sends that id as the `Last-Event-ID` header over SSE and as `lastEventId` on the WebSocket subscribe frame, which is where the server reads `ctx.lastEventId` from, and it sends the caller's input unchanged. Before, the id was merged into an object input as `input.lastEventId` and dropped for any other input, so `ctx.lastEventId` stayed empty and the handler sent again the events the client already had.

This breaks a handler that resumed from `input.lastEventId`: on a reconnect that field is no longer set. Read the token from `ctx.lastEventId` in the handler instead, and drop `lastEventId` from the input schema unless the caller passes it on purpose. (#122)
