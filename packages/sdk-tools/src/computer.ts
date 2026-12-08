/**
 * `loopzero-sdk-tools/computer`: the `computer` tool, which drives the desktop (pointer, keys,
 * screenshots), and the decoder for the X11 `xwd` screenshots it takes on Linux.
 *
 * Its own entry rather than the barrel: `dist/index.js` has a gzip budget, and an app that only
 * runs file and shell tools never drives a desktop (getloopscale/loopzero-sdk#10).
 */

export { type CreateComputerToolOptions, createComputerTool } from "./computer-tool.js";
export {
  readXwdHeader,
  XWD_LIMITS,
  XwdFormatError,
  type XwdHeader,
  XwdNotWrittenError,
  xwdToPng,
} from "./xwd.js";
