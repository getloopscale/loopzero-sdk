---
"loopzero-sdk": patch
---

Require `ws` 8.23.0 or newer as the optional peer. Earlier 8.x releases answer every ping with an automatic pong without a bound, which lets a peer exhaust the process memory (GHSA-37g9-w4hg-h9qr).
