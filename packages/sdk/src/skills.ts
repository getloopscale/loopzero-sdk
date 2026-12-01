/**
 * `loopzero-sdk/skills` — first-party skill discovery + `<skills>` block.
 *
 * `discoverSkills(dir, options?)` discovers `<dir>/<name>/SKILL.md` files under
 * an ARBITRARY directory (not a hardcoded `.loopzero/skills` root), parsing
 * strict YAML frontmatter (`name`/`description` required; `category`/
 * `dependencies` optional) and skipping malformed skills + symlink-escapes. It
 * never throws — a missing/unreadable/non-directory path yields `[]`.
 *
 * `buildSkillsBlock(skills)` renders the prompt-injection-safe `<skills>` system
 * prompt block (name + description XML-escaped; the skill body is not part of
 * the input type, so it cannot leak).
 *
 * `searchSkills(skills, query)` ranks skills by the words of a query, the same search the
 * `skill_search` tool runs when `skills.search` keeps skills out of the prompt.
 *
 * `explainSkills(input)` reports which skills an agent would load, from which root, and which
 * were skipped, from the same walk the runtime performs.
 *
 * The first two are the same primitives the SDK runtime uses internally for
 * `.loopzero/skills` discovery and `<skills>` injection — exposed so consumers
 * orient an agent with one import instead of hand-rolling discovery.
 */

export { binaryOnPath } from "./internal/runtime/skills/binary-on-path.js";
export {
  type DiscoverSkillsOptions,
  discoverSkills,
  type InvalidSkillInfo,
  loadSkillInstructions,
  type Skill,
} from "./internal/runtime/skills/discover-skills.js";
export {
  type ExplainSkillsInput,
  explainSkills,
  resolveSkillRoots,
  type SkillsExplanation,
} from "./internal/runtime/skills/explain-skills.js";
export {
  parseSkillFrontmatter,
  type SkillFrontmatter,
} from "./internal/runtime/skills/skill-frontmatter.js";
export type { SkillRoot, SkillRootKind } from "./internal/runtime/skills/skill-roots.js";
export {
  type SearchableSkill,
  searchSkills,
} from "./internal/runtime/skills/skill-search.js";
export { buildSkillsBlock } from "./internal/runtime/skills/skills-block.js";
