---
"loopzero-sdk": patch
---

A conversation no longer stays locked after its process is killed and restarted in a container. The restarted process gets the same pid, found it in the lock the old one left, and refused every turn with `session_busy`. A process that started after a lock was written is not its owner, so the lock is taken over. The lock of a state directory (`acquireInstanceLock`) had the same fault.
