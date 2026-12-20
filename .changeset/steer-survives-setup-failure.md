---
'loopzero-sdk': patch
---

A message sent with `queueMode: "steer"` while a turn's setup is running still gets answered when that setup throws, for example in an input processor. It runs as a followup turn and the steering send resolves to that turn. Before, both sends rejected with the setup error and the steered message was dropped. (#187)
