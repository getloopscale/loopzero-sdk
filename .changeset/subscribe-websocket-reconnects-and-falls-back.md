---
'loopzero-sdk': patch
---

The WebSocket transport of `subscribe()` reconnects and falls back the way it promised. A socket that closes before the server's `end` frame, such as a dropped connection (1006) or a server going away (1001), now throws `SubscriptionDisconnectError` with `closeCode` and `closeReason`, and `subscribe` reconnects from the last tracked id; before, it ended the subscription as if the stream were complete. A close with 1000, with no code, or with an application code from 4000 to 4999 (which only the server's own `ctx.disconnect(code)` sends) still ends it without reconnecting. With `transport: "auto"`, a refused upgrade switches the subscription to SSE at once, without spending a reconnect attempt; before, every attempt tried WebSocket again until the retries ran out. An abort while the socket is connecting now closes it before the subscribe frame is sent. (#124)
