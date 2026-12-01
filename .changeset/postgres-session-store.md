---
"loopzero-storage-postgres": minor
---

New package `loopzero-storage-postgres` with `PostgresSessionStore`, a `SessionStore` that keeps session records in PostgreSQL. Pass it as `local.sessionStore`. It passes the same conformance suite as `SqliteSessionStore` and returns each record exactly as it was appended. Versioned migrations run on first use under an advisory lock. A schema from a newer release is refused with `PostgresSchemaTooNewError`, and a hand-edited one with `PostgresSchemaDriftError`. The store also implements the single-writer lease as a PostgreSQL advisory lock, which the server drops if the holder's connection dies.
