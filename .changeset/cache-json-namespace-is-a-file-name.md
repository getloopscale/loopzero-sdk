---
'loopzero-sdk-cache': patch
---

`Cache.semantic` with `persistence: { backend: "json" }` refuses a namespace that is not a plain file name (letters, digits, `.`, `-` and `_`, not starting with `.`). The namespace is the snapshot's file name, and the path layer rewrote other names: `./support` and `support` both wrote `support.json`, so one cache's flush erased the other's entries, and `../x` wrote outside `dir`. The in-memory backend accepts any namespace as before. (#185)
