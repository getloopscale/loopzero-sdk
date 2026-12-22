---
"loopzero-storage-redis": patch
---

`RedisStorageError.isRetryable` is true when the connection drops or times out. The client's error classes leave `name` as `"Error"`, so only a refused connection was marked retryable. A zero vector is refused with `ConfigurationError` instead of scoring `NaN`.
