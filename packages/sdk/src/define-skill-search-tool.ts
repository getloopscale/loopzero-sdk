/**
 * `skill_search`: the model finds skills by query instead of reading a list of all of them.
 *
 * The companion of {@link SkillReadTool}: search answers with names and descriptions, read loads
 * the one the model picks. `skills.search` on `Agent.create()` adds both automatically when the
 * skill count passes its threshold; this factory is for an application that assembles its tools
 * itself.
 *
 *   import { Agent, SkillReadTool, SkillSearchTool } from "loopzero-sdk";
 *   import { discoverSkills } from "loopzero-sdk/skills";
 *
 *   const skills = await discoverSkills("./skills");
 *   const agent = await Agent.create({
 *     model: { id: "openai/gpt-4o-mini" },
 *     tools: [SkillSearchTool.create(skills), SkillReadTool.create(skills)],
 *   });
 *
 * @public
 */

import { z } from "zod";
import type { ReadableSkill, SkillReadSource } from "./define-skill-read-tool.js";
import { ConfigurationError } from "./errors.js";
import {
  DEFAULT_SKILL_SEARCH_RESULTS,
  searchSkills,
} from "./internal/runtime/skills/skill-search.js";
import { toJsonSchema } from "./internal/zod-to-json-schema.js";
import type { CustomTool } from "./types/agent.js";

const SkillSearchInputSchema = z.object({
  query: z.string().trim().min(1, "skill_search: `query` is required."),
});

function render(found: readonly ReadableSkill[], total: number, query: string): string {
  if (found.length === 0) {
    return `No skill matches "${query}" among ${total} installed. Try other words.`;
  }
  const lines = found.map((skill) => `- ${skill.name}: ${skill.description}`);
  return [
    `${found.length} skill(s) match "${query}":`,
    ...lines,
    "Call skill_read with a name to load that skill's instructions.",
  ].join("\n");
}

/** Options for {@link SkillSearchTool.create}. @public */
export interface SkillSearchToolOptions {
  /** Most skills one call returns. A positive integer. Default 5. */
  maxResults?: number;
}

/**
 * Factory for the `skill_search` {@link CustomTool}.
 *
 * @public
 */
export class SkillSearchTool {
  private constructor() {}

  /**
   * Builds `skill_search` over a fixed list, or over a function re-read on every call so skills
   * discovered later are found. Malformed input (no `query`) fails at the schema; a query that
   * matches nothing answers with a sentence the model can act on, not an error.
   */
  static create(skills: SkillReadSource, options: SkillSearchToolOptions = {}): CustomTool {
    const limit = options.maxResults ?? DEFAULT_SKILL_SEARCH_RESULTS;
    if (!Number.isInteger(limit) || limit < 1) {
      throw new ConfigurationError(
        `SkillSearchTool.create: maxResults must be a positive integer, got ${String(limit)}`,
        { code: "skill_search_invalid" },
      );
    }
    return {
      name: "skill_search",
      description:
        "Search the installed skills by what you need to do. Returns matching skill names and " +
        "descriptions; load one with skill_read before acting on it.",
      inputSchema: toJsonSchema(SkillSearchInputSchema),
      handler: async (input: Record<string, unknown>): Promise<string> => {
        const { query } = SkillSearchInputSchema.parse(input);
        const all = typeof skills === "function" ? await skills() : skills;
        return render(searchSkills(all, query, { limit }), all.length, query);
      },
    };
  }
}
