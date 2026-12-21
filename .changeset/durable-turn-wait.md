---
"loopzero-sdk": patch
---

With `runLeases`, `run.wait()` resolves only once the turn's last step is written and its lease given up. Before, a process that exited right after `wait()` left the lease held, and `recoverAgentRuns` ran the finished turn again: one more model call, and a session history that no longer matched the answer the caller got. `recoverAgentRuns` no longer reports a turn as `failed` when another process is already writing its session (`session_busy`), since that process is continuing it. Recoverers that reach the same lease store at the same instant now wait for the lock instead of failing: the directory store retries longer and at random and treats a lease lock older than two seconds as left by a dead process (it waited 30 seconds before), and the SQLite store sets its busy timeout before switching to WAL. ([#200](https://github.com/getloopscale/loopzero-sdk/issues/200))
