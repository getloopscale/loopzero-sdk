/**
 * The probe target is resolved with the run's own provider precedence. The client's endpoint is
 * not observable here (every chat-completions client is named "openai"); the model id the
 * provider receives is, and the live decision test proves the endpoint.
 */

import { describe, expect, it } from "vitest";

import { resolveDecisionProbeTarget } from "../../src/internal/decision/decision-probe-target.js";

describe("resolveDecisionProbeTarget", () => {
  it("strips_the_openrouter_prefix_and_keeps_the_vendor_slug", () => {
    const target = resolveDecisionProbeTarget({
      model: "openrouter/google/gemini-2.5-flash-lite",
      apiKey: "sk-or-v1-unit-test-key-not-real",
    });

    expect(target.model).toBe("google/gemini-2.5-flash-lite");
  });

  it("keeps_a_vendor_prefix_whole_when_an_openrouter_key_routes_it_to_openrouter", () => {
    const target = resolveDecisionProbeTarget({
      model: "openai/gpt-4o-mini",
      apiKey: "sk-or-v1-unit-test-key-not-real",
    });

    expect(target.model).toBe("openai/gpt-4o-mini");
  });

  it("strips_the_prefix_an_explicit_route_names", () => {
    const target = resolveDecisionProbeTarget({
      model: "openai/gpt-4o-mini",
      apiKey: "sk-unit-test-key-not-real",
      providers: { routes: [{ capability: "chat", provider: "openai" }] },
    });

    expect(target.model).toBe("gpt-4o-mini");
  });
});
