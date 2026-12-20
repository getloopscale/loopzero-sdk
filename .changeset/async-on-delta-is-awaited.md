---
'loopzero-sdk': patch
---

An async `onDelta` callback passed to `send` now settles before the next callback starts and before `run.wait()` resolves. Before, the run dropped the callback's promise, so callbacks overlapped and could still be running after `run.wait()` reported the run finished. (#120)
