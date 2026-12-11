#!/usr/bin/env node
// Decides how much of the gate a push needs: "release" or "code".
//
// The SDK suite takes about 19 minutes. A release commit changes a CHANGELOG and the `"version"`
// line of a package.json, and on 2026-12-11 the release commit of loopzero-sdk 0.4.5 ran the whole
// suite again after the fix it shipped had already passed it. Nothing a test reads changes in such a
// commit: no test reads a changelog's text, and the version string is not behaviour.
//
// "release" means every file the push changes is a CHANGELOG.md edit, a `.changeset/` file, or a
// package.json whose only changed lines are `"version"`. Anything else is "code", and so is anything
// this script cannot read, so a doubt runs the full gate rather than skipping it.
//
// Usage: node tools/push-scope.mjs <sha>...   (the tips being pushed; the commits origin lacks are read)

import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const VERSION_LINE = /^[-+]\s*"version":\s*"[^"]*",?\s*$/;

/** Record one diff line on the file it belongs to: a create, delete or rename mark, or a +/- line. */
function recordLine(file, line) {
  if (/^(new|deleted) file mode/.test(line) || /^rename (from|to) /.test(line)) {
    file.createdOrDeleted = true;
  } else if (/^[-+]/.test(line) && !/^(---|\+\+\+) /.test(line)) {
    file.changes.push(line);
  }
}

/** Split a unified diff into files: path, whether it was created or deleted, and its +/- lines. */
function filesOf(patch) {
  const files = [];
  for (const line of patch.split("\n")) {
    const header = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
    if (header) files.push({ path: header[2], createdOrDeleted: false, changes: [] });
    else if (files.length > 0) recordLine(files[files.length - 1], line);
  }
  return files;
}

function isReleaseFile(file) {
  if (/(^|\/)CHANGELOG\.md$/.test(file.path)) return !file.createdOrDeleted;
  if (/^\.changeset\//.test(file.path)) return true;
  if (/(^|\/)package\.json$/.test(file.path)) {
    return !file.createdOrDeleted && file.changes.every((line) => VERSION_LINE.test(line));
  }
  return false;
}

/** "release" when every changed file is release bookkeeping, else "code". */
export function pushScope(patch) {
  const files = filesOf(patch);
  if (files.length === 0) return "code";
  return files.every(isReleaseFile) ? "release" : "code";
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const tips = process.argv.slice(2);
  let patch = "";
  try {
    patch = execFileSync(
      "git",
      ["log", "-p", "--format=", "--no-color", "--unified=0", ...tips, "--not", "--remotes=origin"],
      { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
    );
  } catch {
    // An unreadable push is validated in full: printing "code" is the safe answer, not an error.
  }
  console.log(tips.length === 0 ? "code" : pushScope(patch));
}
