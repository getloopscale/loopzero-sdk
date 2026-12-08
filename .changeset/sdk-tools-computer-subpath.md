---
"loopzero-sdk-tools": minor
---

Breaking: the computer-use tool and its X11 screenshot decoder moved from `loopzero-sdk-tools` to the new `loopzero-sdk-tools/computer` sub-path. The names keep their signatures; change the import.

```ts
// before
import { createComputerTool, xwdToPng } from "loopzero-sdk-tools";
// after
import { createComputerTool, xwdToPng } from "loopzero-sdk-tools/computer";
```

Moved: `createComputerTool`, `CreateComputerToolOptions`, `readXwdHeader`, `XWD_LIMITS`, `XwdFormatError`, `XwdHeader`, `XwdNotWrittenError` and `xwdToPng`. The root entry was 40568 bytes gzipped against its 38000 byte budget and is now 37294. An app that runs file and shell tools no longer loads the desktop driver.
