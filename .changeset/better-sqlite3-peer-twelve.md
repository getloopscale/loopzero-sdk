---
"loopzero-sdk": minor
"loopzero-sdk-memory": minor
---

The `better-sqlite3` peer range is `^12.0.0`, down from `^12.0.0 || ^13.0.0` (#17). better-sqlite3 13 ships binaries that need N-API 10, and Node 22.12, the lowest Node these packages support, has N-API 9: opening a database there crashed the process with no error. Stay on better-sqlite3 12 until the Node floor rises.
