---
"loopzero-sdk": patch
---

`meta/*` models (Muse Code) work again with Muse 1.4.x. The client sent the old `{"type":"turn"}` line message, which `muse serve` 1.4.25 rejects with a JSON-RPC error. The client ignored that error, so a turn hung until the caller gave up (#4).

- The client now speaks Muse's JSON-RPC 2.0 session protocol: `initialize`, `session/start` (the system text becomes the session's developer prompt), `turn/start`, then the streamed `item/delta` notifications until `turn/completed`. `muse serve` runs with `--no-session-log`, so Muse writes no session to disk.
- A JSON-RPC error, or a reply that is not JSON-RPC, fails the turn at once with an `AgentRunError` (`provider: "meta"`) that quotes what Muse sent. A failed turn maps Muse's reason too: a billing failure is `quota_exceeded`, and `authRequired` is the existing `muse_not_signed_in` error.
- A turn has a deadline of 10 minutes, handshake included. When it passes, the turn fails with code `timeout`.
- Tool approvals go through `providers.muse.onApproval` as before. Muse's `approval/request` gets an acknowledgement, and the client answers with the approve or deny choice Muse offered.
- The `meta` provider's fallback model is now `muse-spark-1.3`, a model that `muse serve` lists. The old fallback, `muse-code`, is not a Muse model.
