import { expect, it } from "vitest";
import * as pkg from "../src/index.js";

/*
 * #369 — `serveAcp` has exactly one startup failure mode and its class was not exported.
 *
 * A consumer could neither `import` nor `instanceof` it, leaving `err.name` string-matching as the
 * only way to tell "you passed a bad agent" from any other rejection. The asymmetry was the
 * evidence: `PromptTooLargeError` IS exported, with a docblock saying it is exported "so that text
 * has a named origin". Both errors have the same justification.
 */

it("is what serveAcp rejects with for a bad agent", async () => {
  await expect(pkg.serveAcp({ agent: 42 as never })).rejects.toBeInstanceOf(pkg.InvalidAgentError);
});
