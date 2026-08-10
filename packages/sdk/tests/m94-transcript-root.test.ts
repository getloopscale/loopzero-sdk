/**
 * M94 Phase 1 — the transcript root honors LOOPZERO_HOME like its siblings.
 *
 * The ROADMAP says "like `catalog-source-models-dev.ts:49`". Measured: that sibling is
 * **home-anchored with an env override**. The `getLoopZeroHome(cwd)` in `paths.ts`
 * is **cwd-anchored** — reusing it would move the transcript of everyone who does NOT set
 * the variable, far beyond ROADMAP risk #1. See the plan's ADR-2.
 */

import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultBaseDir, transcriptRoot } from "../src/internal/persistence/session-transcript.js";

const original = process.env.LOOPZERO_HOME;
afterEach(() => {
  if (original === undefined) delete process.env.LOOPZERO_HOME;
  else process.env.LOOPZERO_HOME = original;
});

describe("M94 — transcriptRoot", () => {
  it("honors LOOPZERO_HOME when it is set", () => {
    process.env.LOOPZERO_HOME = "/tmp/m94-custom-root";
    expect(transcriptRoot()).toBe("/tmp/m94-custom-root");
  });

  it("ignores an empty or whitespace-only LOOPZERO_HOME (same discipline as the sibling)", () => {
    process.env.LOOPZERO_HOME = "   ";
    expect(transcriptRoot()).toBe(join(homedir(), ".loopzero"));
  });

  it("falls back to ~/.loopzero — NOT to <cwd>/.loopzero (ADR-2)", () => {
    delete process.env.LOOPZERO_HOME;
    expect(transcriptRoot()).toBe(join(homedir(), ".loopzero"));
    expect(transcriptRoot()).not.toBe(join(process.cwd(), ".loopzero"));
  });

  it("defaultBaseDir delegates — an inlined homedir() fails here", () => {
    process.env.LOOPZERO_HOME = "/tmp/m94-delegates";
    expect(defaultBaseDir()).toBe("/tmp/m94-delegates");
  });
});
