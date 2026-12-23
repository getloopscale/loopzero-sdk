---
"loopzero-cli": patch
---

`loopzero-sdk dev` now stops an app that ignores Ctrl+C or `SIGTERM` (#231). The runner promised a `SIGKILL` 5 seconds after forwarding `SIGTERM`, but checked `child.killed`, which is true as soon as the signal is sent, so the `SIGKILL` never went out and the app kept running. It now checks whether the child exited, and kills the child with every process under it, so under `--watch` the app goes too and not only the watch supervisor.
