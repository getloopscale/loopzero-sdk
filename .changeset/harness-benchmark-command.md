---
"loopzero-cli": minor
---

`loopzero-sdk bench` runs a built-in set of seven harness tasks (bug fix, implementing from a spec, a rename across files, writing a config, finding facts in notes and in a large log, and a four-step checklist) against each `--model`, `--repeats` times per task, one model at a time. The agent gets the file tools from `loopzero-sdk-tools` and no shell, and each check runs from outside its working directory. It writes a markdown report and a JSON report with the pass rate per task and per model; `--baseline <json>` compares a run with an earlier one and refuses a baseline from another task set or tool set. Every attempt is a real model run, so run it by hand or on a schedule (#234).
