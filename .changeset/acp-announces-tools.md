---
"loopzero-acp": patch
---

An editor now hears about every tool the agent runs. A `tool_call` is sent when the tool starts, with what it runs in the title, such as `run_command: npm test`, and its arguments in `rawInput`. Before, the host got only updates for a call it had never been told about, which it could not show.
