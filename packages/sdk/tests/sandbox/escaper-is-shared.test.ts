/**
 * The command-injection barrier must have ONE definition.
 *
 * `src/sandbox/` held two independent POSIX single-quote escapers: the exported
 * `shellEscapePosix`, whose docstring states the stakes — *"execute runs via
 * /bin/sh -c, so any untrusted value MUST be quoted to prevent command injection"* —
 * and a private `shellQuote` inside `linux-sandbox.ts` with the same contract in its
 * own words. They were behaviourally identical, so this was never a live hole; it was
 * the shape, and the shape matters more here than almost anywhere else because of what
 * the private copy guarded: the bwrap argv, and the `uploadFile` command that
 * interpolates a base64 payload and a target path into the confined shell — which the
 * surrounding comment identifies as *"exactly where a 'confined' write would turn into
 * command injection."*
 *
 * The failure mode was never "the copies disagree today". It was that a hardening
 * applied to the exported escaper — a new metacharacter case, a NUL guard, a length
 * bound — would reach `provision.ts`, `types.ts`, `scorers.ts` and `eval/code-runner.ts`
 * and silently miss the sandbox's own wrap. This package has already paid for that
 * pattern once and wrote it down: `path-containment.ts` exists because the package
 * *"held it twice, at different strengths, for the same question"*.
 *
 * So this file does not compare two escapers — there is only one now. It asserts the
 * wrap is BUILT FROM it, which is what makes a future private re-implementation fail
 * instead of passing quietly: harden `shellEscapePosix` and these expectations move
 * with it; re-introduce a private copy and they stop matching.
 *
 * The payloads below are deliberately inert. Proving a quoter works needs a string that
 * WOULD break out if unquoted, not one that does damage if it does — a destructive
 * fixture buys no coverage and makes the file hazardous to run.
 */
import { describe, expect, it } from "vitest";

import { wrapCommandForSandbox } from "../../src/sandbox/linux-sandbox.js";
import { shellEscapePosix } from "../../src/sandbox/shell-escape.js";

/** Values chosen because each breaks a naive quoter in a different way. */
const HOSTILE = [
  "echo hi'; echo INJECTED; echo '",
  "$(whoami)",
  "`id`",
  'a"b',
  "a\\b",
  "back' to 'back",
] as const;

describe("the sandbox wrap is built from the shared escaper", () => {
  it.each(HOSTILE)("a command containing %j is quoted by shellEscapePosix", (hostile) => {
    const wrapped = wrapCommandForSandbox("workspace-write", { cwd: "/tmp/x", env: {} }, hostile);
    expect(wrapped, "the workspace-write policy must produce a wrap").not.toBeNull();
    expect(
      String(wrapped),
      "the wrapped command must contain the payload exactly as the SHARED escaper renders it. " +
        "If this fails after a change to shellEscapePosix, the sandbox has grown a private copy again.",
    ).toContain(shellEscapePosix(hostile));
  });

  it("the cwd is quoted by the same escaper, not by an ad-hoc quoter", () => {
    const nasty = "/tmp/dir with spaces/and'quote";
    const wrapped = wrapCommandForSandbox("workspace-write", { cwd: nasty, env: {} }, "true");
    expect(wrapped).not.toBeNull();
    expect(String(wrapped)).toContain(shellEscapePosix(nasty));
  });

  it("shellEscapePosix escapes an embedded single quote", () => {
    // The behavioural checks above are measured AGAINST this contract, so without it
    // they would agree with a broken escaper as happily as a correct one.
    expect(shellEscapePosix("it's")).toBe("'it'\\''s'");
  });
});
