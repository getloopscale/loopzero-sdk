/**
 * `ModelSelection.serviceTier` through the public path: set on the agent's model or on one send's
 * model, it reaches the provider request as `service_tier`, and the tier the provider reports comes
 * back on `RunResult.servedServiceTier`. A provider with no service tier refuses the request with a
 * typed error instead of sending it without the tier.
 *
 * `globalThis.fetch` is replaced by a recorder that answers the chat endpoint with OpenRouter's own
 * chunks, recorded on 2026-12-01 against `openai/gpt-6-luna` with and without
 * `service_tier: "priority"` (`tests/fixtures/openrouter-service-tier-recordings-2026-12-01/`).
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigurationError } from "../src/errors.js";
import { Agent, type AgentOptions, type ModelSelection } from "../src/index.js";
import { useTempCwd } from "./helpers/temp-workspace.js";

useTempCwd("loopzero-service-tier-");

const OPENROUTER_KEY = `sk-or-v1-${"0".repeat(64)}`;
const MODEL_ID = "openrouter/openai/gpt-6-luna";
const DIR = join(import.meta.dirname, "fixtures/openrouter-service-tier-recordings-2026-12-01");

function recordedSse(file: string): Response {
  const chunks = JSON.parse(readFileSync(join(DIR, file), "utf8")) as unknown[];
  const frames = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`);
  return new Response(`${frames.join("")}data: [DONE]\n\n`, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

let chatBodies: Record<string, unknown>[] = [];

function urlOf(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

beforeEach(() => {
  chatBodies = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (!urlOf(input).endsWith("/chat/completions")) {
      return new Response(JSON.stringify({ error: { message: "not stubbed" } }), { status: 404 });
    }
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    chatBodies.push(body);
    return recordedSse(
      body.service_tier === "priority"
        ? "openai-gpt-6-luna-priority-stream-chunks.json"
        : "openai-gpt-6-luna-default-stream-chunks.json",
    );
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function withAgent<T>(
  options: Partial<AgentOptions>,
  use: (agent: Awaited<ReturnType<typeof Agent.create>>) => Promise<T>,
): Promise<T> {
  const agent = await Agent.create({
    apiKey: OPENROUTER_KEY,
    providers: { routes: [{ capability: "chat", provider: "openrouter" }] },
    local: { cwd: process.cwd() },
    ...options,
  });
  try {
    return await use(agent);
  } finally {
    await agent.dispose?.();
  }
}

describe("service tier on the agent's model", () => {
  it("sends_the_tier_and_reports_the_tier_openrouter_served", async () => {
    const result = await withAgent({ model: { id: MODEL_ID, serviceTier: "priority" } }, (agent) =>
      agent.send("Reply with the single letter A.").then((run) => run.wait()),
    );

    expect(chatBodies).toHaveLength(1);
    expect(chatBodies[0]?.service_tier).toBe("priority");
    expect(result.status).toBe("finished");
    expect(result.servedServiceTier).toBe("priority");
  });

  it("sends_no_tier_when_the_model_names_none", async () => {
    const result = await withAgent({ model: MODEL_ID }, (agent) =>
      agent.send("Reply with the single letter A.").then((run) => run.wait()),
    );

    expect("service_tier" in (chatBodies[0] ?? {})).toBe(false);
    expect(result.servedServiceTier).toBe("default");
  });
});

describe("service tier on one send", () => {
  it("sends_the_tier_given_on_the_send_model", async () => {
    const fast: ModelSelection = { id: MODEL_ID, serviceTier: "priority" };

    const result = await withAgent({ model: MODEL_ID }, (agent) =>
      agent.send("Reply with the single letter A.", { model: fast }).then((run) => run.wait()),
    );

    expect(chatBodies[0]?.service_tier).toBe("priority");
    expect(result.servedServiceTier).toBe("priority");
  });
});

describe("service tier refusals", () => {
  it("fails_the_run_with_service_tier_unsupported_on_a_provider_without_tiers", async () => {
    const result = await withAgent(
      {
        apiKey: `gsk_${"0".repeat(52)}`,
        model: { id: "groq/llama-3.3-70b-versatile", serviceTier: "priority" },
        providers: { routes: [{ capability: "chat", provider: "groq" }] },
      },
      (agent) => agent.send("hi").then((run) => run.wait()),
    );

    expect(chatBodies).toHaveLength(0);
    expect(result.status).toBe("error");
    expect(result.error?.code).toBe("service_tier_unsupported");
    expect(result.error?.message).toContain('"groq"');
  });

  it("rejects_an_unknown_tier_at_create_before_any_request", async () => {
    let caught: unknown;
    try {
      await Agent.create({
        apiKey: OPENROUTER_KEY,
        // A JavaScript caller is not held to the type.
        model: { id: MODEL_ID, serviceTier: "turbo" as ModelSelection["serviceTier"] },
        providers: { routes: [{ capability: "chat", provider: "openrouter" }] },
        local: { cwd: process.cwd() },
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ConfigurationError);
    expect((caught as ConfigurationError).code).toBe("invalid_service_tier");
    expect((caught as Error).message).toContain('"turbo"');
    expect(chatBodies).toHaveLength(0);
  });
});
