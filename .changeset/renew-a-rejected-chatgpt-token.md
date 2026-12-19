---
"loopzero-sdk": minor
---

The `openai-chatgpt` provider now renews a token the ChatGPT backend rejects with 401 before its stored expiry, for example after a subscription lapsed and was renewed. It refreshes once through the stored refresh token, saves the new token and sends the request again. When the refresh fails, or the new token is rejected too, it throws `AuthenticationError` with code `oauth_sign_in_again` and a message that names the login command. `resolveCredential` and `ensureFreshCredential` take a new `rejectedAccess` option for the same purpose.
