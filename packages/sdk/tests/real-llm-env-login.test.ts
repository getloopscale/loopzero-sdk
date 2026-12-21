/**
 * Which credential the real-LLM suites run on. The eval workflow runs them on the owner's ChatGPT
 * login (`LIVE_MODEL=openai-chatgpt/...` with the login's directory in `LOOPZERO_AUTH_HOME`)
 * because the OpenRouter key's monthly limit ran out; a suite that read only provider keys skipped
 * green on that job.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { resolveRealLlmEnv } from "./integration/real-llm/_helpers/real-llm-env.js";

const NAMES = ["LIVE_MODEL", "LOOPZERO_AUTH_HOME", "OPENROUTER_API_KEY", "OPENAI_API_KEY"] as const;
let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]));
  for (const name of NAMES) delete process.env[name];
});
afterEach(() => {
  for (const name of NAMES) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

describe("a real-LLM suite on the ChatGPT login", () => {
  it("test_runs_the_subscription_model_keyless_when_the_login_is_present", () => {
    process.env.LIVE_MODEL = "openai-chatgpt/gpt-5.6-luna";
    process.env.LOOPZERO_AUTH_HOME = "/tmp/chatgpt";

    const live = resolveRealLlmEnv("openrouter");

    expect(live).toMatchObject({
      shouldSkip: false,
      model: "openai-chatgpt/gpt-5.6-luna",
      apiKey: "local",
    });
  });

  it("test_wins_over_a_provider_key_in_the_same_job", () => {
    process.env.LIVE_MODEL = "openai-chatgpt/gpt-5.6-luna";
    process.env.LOOPZERO_AUTH_HOME = "/tmp/chatgpt";
    process.env.OPENROUTER_API_KEY = "sk-or-placeholder";

    const live = resolveRealLlmEnv("openrouter");

    expect(live.model).toBe("openai-chatgpt/gpt-5.6-luna");
    expect(live.apiKey).toBe("local");
  });

  it("test_skips_and_names_the_variable_when_the_login_is_missing", () => {
    process.env.LIVE_MODEL = "openai-chatgpt/gpt-5.6-luna";

    const live = resolveRealLlmEnv("openrouter");

    expect(live.shouldSkip).toBe(true);
    expect(live.skipReason).toContain("LOOPZERO_AUTH_HOME");
  });

  it("test_leaves_a_native_only_scenario_to_its_own_key", () => {
    process.env.LIVE_MODEL = "openai-chatgpt/gpt-5.6-luna";
    process.env.LOOPZERO_AUTH_HOME = "/tmp/chatgpt";

    const live = resolveRealLlmEnv("openai", { nativeOnly: true });

    expect(live.shouldSkip).toBe(true);
  });

  it("test_ignores_a_live_model_off_the_subscription_route", () => {
    process.env.LIVE_MODEL = "google/gemini-3.1-flash-lite";
    process.env.OPENROUTER_API_KEY = "sk-or-placeholder";

    const live = resolveRealLlmEnv("openrouter");

    expect(live.model).toBe("openai/gpt-4o-mini");
    expect(live.apiKey).toBe("sk-or-placeholder");
  });
});
