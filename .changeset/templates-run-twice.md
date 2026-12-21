---
"loopzero-cli": patch
---

The multi-agent, rag-agent and workflow-automation templates created their agents with fixed ids (`multi-classifier`, `rag-agent`, `workflow-analyst`). Agents persist under the project's `.loopzero/`, and `Agent.create` refuses an id that is already registered, so a scaffolded project worked once and then failed every later run with `Agent "<id>" already exists` (#193). multi-agent now gives each `forSession` call a new id, and rag-agent and workflow-automation let the SDK generate one, so every run starts fresh agents as those templates intended. The chatbot template keeps its fixed id with `Agent.getOrCreate`, which resumes the stored conversation on purpose.
