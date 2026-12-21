import { describe, expect, it } from "vitest";

import { boundFetch } from "../../src/internal/runtime-fetch.js";

describe("runtime fetch is bound", () => {
  it("binds the global to its own receiver", () => {
    // The property that fails on workerd, asserted where it can be: a bound function reports a
    // receiver that is not the object it gets attached to.
    const holder = { f: boundFetch() };

    expect(holder.f.name).toContain("fetch");
    // `bind` produces a new function object, so it is not the global itself — which is the whole
    // point: the global would take `holder` as its `this`.
    expect(holder.f).not.toBe(globalThis.fetch);
  });

  it("returns an override untouched", () => {
    // COUNTERPROOF: a test double must reach the transport as itself. Binding an injected fetch would
    // break every suite that asserts on the function it passed in.
    const injected = (async () => new Response("x")) as unknown as typeof fetch;

    expect(boundFetch(injected)).toBe(injected);
  });
});
