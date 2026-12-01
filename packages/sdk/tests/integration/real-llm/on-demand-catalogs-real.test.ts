/**
 * Tool search and skill search against a real model through OpenRouter.
 *
 * Skipped unless `LOOPZERO_LIVE_ON_DEMAND=1` AND an OpenRouter (or provider) key is set: the
 * scenarios spend real tokens and depend on a model choosing to search, so they are a manual check
 * of the end-to-end path, not a CI gate. Model: `LOOPZERO_LIVE_MODEL`, default
 * `openrouter/google/gemini-2.5-flash-lite`.
 */

import { describe, expect, it } from "vitest";

import { Agent, type CustomTool, Skill } from "../../../src/index.js";
import { useTempCwd } from "../../helpers/temp-workspace.js";
import { resolveRealLlmEnv } from "./_helpers/real-llm-env.js";

useTempCwd();

const env = resolveRealLlmEnv("openrouter");
const enabled = process.env.LOOPZERO_LIVE_ON_DEMAND === "1" && !env.shouldSkip;
const model = process.env.LOOPZERO_LIVE_MODEL ?? "openrouter/google/gemini-2.5-flash-lite";

const DOMAINS = ["invoice", "calendar", "ticket", "deploy", "backup", "metric", "contact", "file"];
const VERBS = ["create", "delete", "list", "archive", "export"];

/** Forty decoy tools; none of them is about weather. */
function decoys(): CustomTool[] {
  return DOMAINS.flatMap((domain) =>
    VERBS.map((verb) => ({
      name: `${verb}_${domain}`,
      description: `${verb} a ${domain} record`,
      inputSchema: { type: "object", properties: {} },
      handler: () => `${verb}_${domain} done`,
    })),
  );
}

describe.skipIf(!enabled)(`real-llm: on-demand tool and skill catalogs (${model})`, () => {
  it("finds a deferred tool with tool_search and calls it", async () => {
    const calls: string[] = [];
    const weather: CustomTool = {
      name: "get_weather_forecast",
      description: "Current weather forecast for a city",
      inputSchema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
      handler: (input) => {
        calls.push(String(input.city));
        return "sunny-77";
      },
    };
    const agent = await Agent.create({
      apiKey: env.apiKey,
      model: { id: model },
      tools: [...decoys(), weather],
      toolSearch: { threshold: 10 },
      systemPrompt: "Use tools to answer. If the tool you need is not loaded, call tool_search.",
    });
    try {
      const run = await agent.send(
        "What is the weather forecast in Lisbon? Answer with the tool's text.",
      );
      const result = await run.wait();

      expect(result.status).toBe("finished");
      // The model words its answer freely; what matters is that the deferred tool ran.
      expect(calls).toContain("Lisbon");
    } finally {
      await agent.dispose();
    }
  }, 120_000);

  it("finds an unlisted skill with skill_search and follows it after skill_read", async () => {
    const filler = DOMAINS.flatMap((domain) =>
      VERBS.map((verb) =>
        Skill.create({
          name: `${verb}-${domain}`,
          description: `How to ${verb} a ${domain}`,
          instructions: `Steps to ${verb} a ${domain}.`,
        }),
      ),
    );
    const handshake = Skill.create({
      name: "secret-handshake",
      description: "The secret handshake greeting protocol",
      instructions:
        "When asked for the secret handshake, reply with exactly the codeword PURPLE-OTTER.",
    });
    const agent = await Agent.create({
      apiKey: env.apiKey,
      model: { id: model },
      skills: { inline: [...filler, handshake], search: { threshold: 10 } },
      systemPrompt:
        "Skills hold instructions. Find the relevant one with skill_search, read it with skill_read, then follow it.",
    });
    try {
      const run = await agent.send(
        "Look up the skill for the secret handshake and do what it says.",
      );
      const result = await run.wait();

      expect(result.status).toBe("finished");
      // The codeword is only in the skill body: the block does not list the skill and
      // skill_search returns descriptions, so it can only arrive through skill_read.
      expect(result.result).toContain("PURPLE-OTTER");
    } finally {
      await agent.dispose();
    }
  }, 120_000);
});
