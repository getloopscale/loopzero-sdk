---
"loopzero-sdk": minor
---

A tool result too large for the model no longer reaches it whole (#233). Before, a tool that returned 1,000,000 characters sent all of them in the next model request, which overflows most context windows. Now a result longer than 80,000 characters is saved to `tool-results/` under the project's state directory, and the model gets its first 3,000 and last 1,000 characters, its length and an id. The new `read_tool_result` tool, declared from the first offloaded result on and kept in later sends of the session, reads any part of it back by id. `AgentOptions.toolResultOffload` sets the limit (`maxChars`) and where results are saved (`backend`, any `FilesystemBackend`); `false` sends results whole as before. A custom tool can set its own limit with `maxResultChars`. A custom tool named `read_tool_result` now fails `Agent.create` with `tool_result_offload_name_taken` unless offload is off.
