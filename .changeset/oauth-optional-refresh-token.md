---
"loopzero-sdk": minor
---

An OAuth credential without a refresh token can be stored. RFC 6749 makes the refresh token optional, and LinkedIn issues none to apps outside its partner programme, so `writeCredential` and `persistOAuthTokens` refused those tokens and the expiry was lost.

- `refresh` is optional on `StoredOAuthCredential` and `OAuthTokens`. An empty string is stored and read back as absent, so no caller sees `refresh: ""`. An empty `access` is still refused.
- `exchangeCode` and `refreshOAuthTokens` accept a token response with no `refresh_token`.
- `ensureFreshCredential` returns such a credential until it expires. After that it throws `AuthCallbackError` with code `oauth_refresh_token_missing` ("sign in again") and does not call the token endpoint.
- A refresh response that does not rotate the refresh token keeps the one already stored. It failed with `token response had no refresh_token` before.
