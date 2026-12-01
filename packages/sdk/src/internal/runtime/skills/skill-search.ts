import type { SkillSearchSettings } from "../../../types/on-demand-catalog.js";
import { rankByQuery } from "../../tool-registry/keyword-rank.js";

/**
 * What `searchSkills` ranks: the frontmatter the `<skills>` block would show, plus the optional
 * category, which is searched as an extra term. A discovered `Skill` and an `InlineSkill` both fit.
 *
 * @public
 */
export interface SearchableSkill {
  name: string;
  description: string;
  category?: string;
}

/**
 * The skills most relevant to `query`, best first, at most `limit` (default 5). Matching is by
 * words in the name, the description and the category; a skill that matches none is left out.
 * Exposed on `loopzero-sdk/skills` so an application can run the same search `skill_search` runs.
 *
 * @public
 */
export function searchSkills<T extends SearchableSkill>(
  skills: readonly T[],
  query: string,
  options?: { limit?: number },
): T[] {
  const entries = skills.map((skill) => ({
    name: skill.name,
    description: skill.description,
    keywords: skill.category !== undefined ? [skill.category] : [],
    skill,
  }));
  return rankByQuery(entries, query, options?.limit ?? DEFAULT_SKILL_SEARCH_RESULTS).map(
    (entry) => entry.skill,
  );
}

/** Default cap on one `skill_search` answer. @internal */
export const DEFAULT_SKILL_SEARCH_RESULTS = 5;

const DEFAULT_SKILL_SEARCH_THRESHOLD = 20;

/** How one send discloses its skills: which stay in the prompt, and whether search tools are needed. @internal */
export interface SkillDisclosure<T> {
  /** Skills the `<skills>` block lists by name. */
  listed: T[];
  /** Skills left out of the block, reachable through `skill_search`. 0 when search is off. */
  unlistedCount: number;
  /** True when the run gets `skill_search` and `skill_read`. */
  searchActive: boolean;
}

/**
 * Splits the model-visible skills into listed and searched ones per `settings`. With search off or
 * not triggered, every skill is listed, exactly as before the option existed.
 *
 * @internal
 */
export function planSkillDisclosure<T extends { name: string }>(
  visible: readonly T[],
  settings: SkillSearchSettings | undefined,
): SkillDisclosure<T> {
  const all = { listed: [...visible], unlistedCount: 0, searchActive: false };
  if (settings === undefined || visible.length === 0) return all;
  const threshold = settings.threshold ?? DEFAULT_SKILL_SEARCH_THRESHOLD;
  const active = settings.mode === "always" || visible.length > threshold;
  if (!active) return all;
  const alwaysListed = new Set(settings.alwaysListed ?? []);
  const listed = visible.filter((skill) => alwaysListed.has(skill.name));
  return { listed, unlistedCount: visible.length - listed.length, searchActive: true };
}
