---
"loopzero-sdk": minor
---

Add tool search, skill search and MCP notifications.

- `toolSearch` on `Agent.create` defers MCP and custom tools behind a `tool_search` tool once the catalog passes a threshold; a found tool is declared and callable from the next model step.
- `skills.search` lists only the chosen skills in the `<skills>` block and gives the run `skill_search` and `skill_read` over the rest. `SkillSearchTool` and `searchSkills` expose the same search.
- `mcpNotifications(connection)` gives a `connectMcpServer` connection `watchNotifications`, `subscribeResource`, `unsubscribeResource` and `setLogLevel`, with typed notification events over stdio and the Streamable HTTP server-to-client stream. `routeMcpNotificationsToAgent` turns notifications into agent turns. The MCP client now answers a server `ping` with an empty result.
