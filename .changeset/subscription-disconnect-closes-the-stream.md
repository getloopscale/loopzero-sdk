---
'loopzero-sdk': patch
---

`ctx.disconnect()` closes an SSE subscription. The response ends at once, even while the handler is still awaiting, and a value the handler yields after the call is dropped with the handler returned. Before, the call only aborted `ctx.signal`, and the client kept receiving whatever the handler yielded next. `MountedSubscriptions` gains `close()` for a server shutdown: it aborts every active handler's `ctx.signal`, ends each SSE response, closes each WebSocket with code 1001, and answers later requests with HTTP 503. Call it before `server.close()`, which waits for open connections. A cancelled subscription no longer sends an `end` or `error` frame on either transport. (#121)
