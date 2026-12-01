import { escapeBlockBody } from "../system-prompt/escape.js";

/**
 * Render the `<skills>` system-prompt block from a skill list.
 *
 * Input is the structural subset `{ name, description }` — the skill BODY is
 * NOT in the type, so it cannot leak into the prompt. Both fields are passed
 * through `escapeBlockBody` to neutralise prompt-injection vectors hidden in
 * user-controlled SKILL.md frontmatter (injection-escape ADR).
 *
 * Returns `undefined` for an empty list so the caller can omit the block.
 *
 * Public via `loopzero-sdk/skills`.
 *
 * @public
 */
export function buildSkillsBlock(
  skills: ReadonlyArray<{ name: string; description: string }>,
): string | undefined {
  return renderSkillsBlock(skills, 0);
}

/**
 * {@link buildSkillsBlock} plus, when `unlistedCount` is positive, one closing line saying how many
 * further skills `skill_search` reaches (`skills.search`). With unlisted skills the block is
 * rendered even if none is listed by name.
 *
 * @internal
 */
export function renderSkillsBlock(
  skills: ReadonlyArray<{ name: string; description: string }>,
  unlistedCount: number,
): string | undefined {
  if (skills.length === 0 && unlistedCount <= 0) return undefined;
  const lines = skills.map(
    (skill) => `  - ${escapeBlockBody(skill.name)}: ${escapeBlockBody(skill.description)}`,
  );
  if (unlistedCount > 0) {
    const more = skills.length > 0 ? "more " : "";
    lines.push(
      `  (${unlistedCount} ${more}skill(s) are installed and not listed. Call skill_search to find one by what you need, then skill_read to load it.)`,
    );
  }
  return `<skills>\n${lines.join("\n")}\n</skills>`;
}
