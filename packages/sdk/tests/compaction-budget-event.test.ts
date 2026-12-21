import { describe, expect, it } from "vitest";

import { resolveEffectiveContextWindow } from "../src/compaction.js";
import { buildContextBudgetEvent } from "../src/internal/runtime/lifecycle/context-budget-event.js";
import type { RunEvent } from "../src/types/run-events.js";

describe("M77 T2.1 — structured context-budget event", () => {
  it("test_a_model_outside_the_catalog_emits_compaction_fallback", () => {
    const resolved = resolveEffectiveContextWindow({ margin: 0.95, floor: 128_000 });
    const event = buildContextBudgetEvent("openrouter/some-model", resolved);

    expect(event, "an unknown model must produce an event, not silence").toBeDefined();
    expect(event?.type).toBe("compaction_fallback");
  });

  it("test_the_event_carries_the_MODEL_and_the_assumed_WINDOW", () => {
    // Without the model, the surface does not know WHICH configuration to fix. Without the window, the user does not
    // know what they are being measured against — and the gauge lies again, which is DoD 6 of this same
    // milestone.
    const resolved = resolveEffectiveContextWindow({ margin: 0.95, floor: 128_000 });
    const event = buildContextBudgetEvent("openrouter/x", resolved);

    expect(event?.model).toBe("openrouter/x");
    expect(event?.window).toBe(121_600);
  });

  it("test_a_model_IN_the_catalog_emits_neither", () => {
    // Mandatory COUNTER-PROOF: without it, an implementation that always emitted would pass both
    // tests above — and the event would become noise the surface learns to ignore.
    const resolved = resolveEffectiveContextWindow({ catalog: 200_000, margin: 0.95 });
    expect(buildContextBudgetEvent("gpt-5.4", resolved)).toBeUndefined();
  });

  it("test_an_override_is_also_silent_because_the_user_ALREADY_knows", () => {
    // The user who declared the window does not need to be told it was used.
    const resolved = resolveEffectiveContextWindow({ override: 50_000, margin: 0.95 });
    expect(buildContextBudgetEvent("anything", resolved)).toBeUndefined();
  });

  it("test_the_event_is_a_LEGITIMATE_RunEvent_variant", () => {
    // A type proof, not an execution one: if `compaction_fallback` were not part of the `RunEvent` union,
    // this assignment would fail at COMPILE time. `tsc` is what checks, not vitest.
    const resolved = resolveEffectiveContextWindow({ margin: 0.95, floor: 128_000 });
    const event = buildContextBudgetEvent("m", resolved);
    if (event !== undefined) {
      const asRunEvent: RunEvent = event;
      expect(asRunEvent.type).toBe("compaction_fallback");
    }
  });
});
