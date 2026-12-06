---
"loopzero-sdk": minor
---

`loopzero-sdk/mcp-events` now speaks the MCP Events extension (SEP-3415) with webhook delivery, the profile servers on the official MCP SDKs and ChatGPT use. Before, it sent `events/subscribe` with a `callbackUrl` and checked an `x-mcp-signature` header that no such server sends, so no subscription to a real server got past the first call (#9).

- `subscribe` sends one `events/subscribe` per event name with `delivery: { mode: "webhook", url, secret }` and a fresh `whsec_` secret, answers the server's verification challenge, and renews each subscription before its `refreshBefore`. `arguments` is sent with each one and `onError` hears about a failed renewal. With `events` omitted it subscribes to what `events/list` offers with webhook delivery.
- Deliveries are verified with Standard Webhooks headers: `signMcpEventWebhook`, `verifyMcpEventWebhook` and `createMcpEventSecret` are new. A retried `webhook-id` is answered without a second `onEvent`.
- `McpEventSubscription.subscriptions` lists each subscription the server granted. `subscriptionId` still names the first one and is deprecated.
- `signMcpEvent`, `verifyMcpEventSignature` and `MCP_EVENT_SIGNATURE_HEADER` keep their `sha256=` behaviour and are deprecated: the subscriber no longer uses them.
