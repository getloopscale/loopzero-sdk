/**
 * GitHub commit, Actions and checks answers recorded on 2026-12-01, with their source URLs and the
 * fields cut from each listed in `recordings.json` next to them. The job log tail is the last
 * 4,593 bytes of job 142615621761 of `nodejs/node`, read with an explicit byte range.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

const DIR = join(import.meta.dirname, "fixtures", "github-ci-recordings-2026-12-01");

/** Parse one recorded JSON body. */
export function ciRecording(name: string): unknown {
  return JSON.parse(readFileSync(join(DIR, `${name}.json`), "utf8")) as unknown;
}

/** The recorded log tail, as the storage answered the range request. */
export function recordedLogTail(): string {
  return readFileSync(join(DIR, "job-log-tail.txt"), "utf8");
}
