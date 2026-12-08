---
"loopzero-sdk": minor
---

`CustomTool.endsRun` makes a terminal tool. The first call whose handler returns ends the run as `finished`, with the handler's text as `RunResult.result`, and the model is not called again. A model that kept calling a "submit the answer" tool after each `ok` used to run the iteration budget out, and the run rejected although the tool held a valid answer. A call that throws goes back to the model as an error result and the run continues, so the model can correct its input. The `stop` hook fires as on any clean finish. This is `tool_use_behavior: "stop_on_first_tool"` in the OpenAI Agents SDK and `return_direct` in LangChain.
