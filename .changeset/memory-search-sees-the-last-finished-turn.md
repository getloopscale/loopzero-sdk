---
"loopzero-sdk": patch
---

`memory_search` over the sessions corpus now finds the turn that finished last, also when another agent in the same process ran it. The transcript of a finished turn is written after `send()` resolves, and the index learned about it only at its next sync, so a search made right after the turn could miss it. A search now waits for the transcripts of turns that already ended under its memory root, at most 10 seconds, and syncs the index when a transcript landed since its last sync. A search made while another turn is still running does not wait for that turn ([getloopscale/loopzero#109](https://github.com/getloopscale/loopzero/issues/109)).
