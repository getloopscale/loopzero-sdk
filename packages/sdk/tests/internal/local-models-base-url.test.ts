/**
 * `LoopZero.models.list({ provider })` for a provider with no key asks the provider's own server for
 * its models. That server is the one the router sends turns to, so the environment variable that
 * moves one moves the other: a list read from the default port while turns go elsewhere lists
 * models the agent cannot reach.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LoopZero } from "../../src/index.js";

const VARIABLES = [
  "LMSTUDIO_HOST",
  "LLAMACPP_HOST",
  "OMLX_HOST",
  "BIFROST_BASE_URL",
  "OLLAMA_HOST",
];
const saved: Record<string, string | undefined> = {};
const realFetch = global.fetch;
let requested: string[] = [];

beforeEach(() => {
  requested = [];
  for (const name of VARIABLES) {
    saved[name] = process.env[name];
    delete process.env[name];
  }
  global.fetch = vi.fn(async (input: string | URL | Request) => {
    requested.push(String(input instanceof Request ? input.url : input));
    return new Response(JSON.stringify({ object: "list", data: [{ id: "m", object: "model" }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  global.fetch = realFetch;
  for (const name of VARIABLES) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

describe("models.list for a keyless provider", () => {
  it.each([
    ["lmstudio", "LMSTUDIO_HOST", "http://box:1234", "http://box:1234/v1/models"],
    ["llamacpp", "LLAMACPP_HOST", "http://box:8080", "http://box:8080/v1/models"],
    ["omlx", "OMLX_HOST", "http://mac-studio.local:8000", "http://mac-studio.local:8000/v1/models"],
    ["bifrost", "BIFROST_BASE_URL", "http://gw:9000/openai", "http://gw:9000/openai/v1/models"],
    ["ollama", "OLLAMA_HOST", "http://gpu:11434", "http://gpu:11434/v1/models"],
  ])("asks %s at the host %s names", async (provider, variable, host, expected) => {
    process.env[variable] = host;

    await LoopZero.models.list({ provider });

    expect(requested).toEqual([expected]);
  });

  it("asks the profile's default server when no variable is set", async () => {
    await LoopZero.models.list({ provider: "omlx" });

    expect(requested).toEqual(["http://localhost:8000/v1/models"]);
  });
});
