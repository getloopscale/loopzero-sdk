import { type Agent, defineTool } from "@getloopscale/loopzero-sdk";
import { Cache } from "@getloopscale/loopzero-sdk-cache";
import { createListDirTool, createReadFileTool } from "@getloopscale/loopzero-sdk-tools";

const a: Agent = null as never;
const c = Cache.semantic({} as never);
const r = createReadFileTool({ cwd: "" });
const l = createListDirTool({ cwd: "" });

export { a, c, defineTool, l, r };
