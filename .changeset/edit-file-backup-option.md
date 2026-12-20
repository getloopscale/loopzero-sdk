---
'loopzero-sdk-tools': minor
---

`createEditFileTool` takes `backup?: boolean`. It defaults to `true`, which keeps today's behaviour: every successful edit first copies the old content to `<path>.bak`. With `backup: false` the tool writes only the edited file, on the local disk and through an injected `filesystem` alike, and the description sent to the model no longer mentions a `.bak`. A coding agent whose workspace is under version control can turn the copy off so edits stop leaving `.bak` files next to the sources. (getloopscale/loopzero#162)
