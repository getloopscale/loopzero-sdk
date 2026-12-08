/**
 * The computer-use tool and its X11 screenshot decoder are on `loopzero-sdk-tools/computer`.
 *
 * `dist/index.js` has a gzip budget of 38000 bytes and was at 40568 (getloopscale/loopzero-sdk#10).
 * Driving the desktop is one cohesive feature that an app running file and shell tools never calls,
 * like the hub tools on `/github` and `/huggingface`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import * as ComputerEntry from "../src/computer.js";
import * as Barrel from "../src/index.js";

const NAMES = [
  "createComputerTool",
  "readXwdHeader",
  "XWD_LIMITS",
  "XwdFormatError",
  "XwdNotWrittenError",
  "xwdToPng",
] as const;

describe("loopzero-sdk-tools/computer", () => {
  it("exports the computer tool and the xwd decoder", () => {
    for (const name of NAMES) expect(ComputerEntry, name).toHaveProperty(name);
  });

  it("keeps them off the root barrel", () => {
    expect(NAMES.filter((name) => name in Barrel)).toEqual([]);
  });

  it("is a published sub-path with ESM and CJS types", () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, "..", "package.json"), "utf8")) as {
      exports: Record<string, { import: { types: string }; require: { types: string } }>;
    };
    expect(pkg.exports["./computer"]?.import.types).toBe("./dist/computer.d.ts");
    expect(pkg.exports["./computer"]?.require.types).toBe("./dist/computer.d.cts");
  });
});
