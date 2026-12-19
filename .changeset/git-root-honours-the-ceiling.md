---
"loopzero-sdk": patch
---

The search for a project's git root, which keys the Claude Code memory directory and bounds context discovery, now stops at `GIT_CEILING_DIRECTORIES` as git does: it does not move up into a directory that variable names. Before, a `.git` left in a parent such as the system temp directory made every directory below it one repository ([#25](https://github.com/getloopscale/loopzero-sdk/issues/25)).
