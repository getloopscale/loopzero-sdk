/**
 * `MuseClient` against the installed `muse serve` (getloopscale/loopzero-sdk#4).
 *
 * Skipped unless `LOOPZERO_REAL_MUSE=1` and the `muse` CLI is on PATH. The turn runs on Muse's
 * built-in echo provider (`--provider echo`), which answers without calling a model, so it spends
 * nothing while still exercising the real binary's MSP handshake, session, streamed deltas and turn
 * terminal. Measured on 2026-12-01 with Muse Code 1.4.25:
 *
 *   LOOPZERO_REAL_MUSE=1 pnpm --filter=loopzero-sdk exec vitest run \
 *     tests/integration/live/muse-serve-live.test.ts
 *
 * The `meta/` route with a real model is `tests/integration/real-llm/meta-pong.test.ts`.
 */

import { describe, expect, it } from "vitest";

import { MuseClient } from "../../../src/internal/llm/muse.js";
import {
  createStdioMuseTransport,
  resolveMuseBinary,
} from "../../../src/internal/llm/muse-transport.js";

const enabled = process.env.LOOPZERO_REAL_MUSE === "1" && resolveMuseBinary("muse") !== undefined;

describe.skipIf(!enabled)("live: muse serve", () => {
  it("completes_a_turn_on_the_echo_provider_over_msp", async () => {
    const client = new MuseClient({
      transport: createStdioMuseTransport("muse", ["--provider", "echo"]),
    });
    const gen = client.stream(
      {
        model: "muse-spark-1.3",
        system: "You are a terse test assistant.",
        messages: [{ role: "user", content: [{ type: "text", text: "pong" }] }],
      },
      new AbortController().signal,
    );
    const deltas: string[] = [];
    let r = await gen.next();
    while (!r.done) {
      if (r.value.type === "text_delta") deltas.push(r.value.text);
      r = await gen.next();
    }

    expect(r.value.text).toBe("echo: pong");
    expect(deltas.join("")).toBe("echo: pong");
  }, 60_000);
});
