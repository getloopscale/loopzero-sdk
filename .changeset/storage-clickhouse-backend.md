---
'loopzero-storage-clickhouse': minor
---

`ClickHouseSessionStore`, a `SessionStore` over a ClickHouse table with batches ordered by the server's clock. It has no lease and no `forkRecords`.
