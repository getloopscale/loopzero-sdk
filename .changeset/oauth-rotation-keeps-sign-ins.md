---
'loopzero-sdk': patch
---

A sign-in started before the cookie secret rotated finishes after it. When `getCookieSecret()` returns a rotation array, the OAuth transaction cookie is encrypted with the first secret and read with any of them; only the first was tried, so the callback failed with `oauth_transaction_expired` even with the old secret still listed. `readTransactionCookie` also takes the array. (#184)
