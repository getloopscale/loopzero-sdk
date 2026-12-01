// Owner: `internal/agent-loop/` (2 of 4 importers). Derived from the import graph, not declared —
// `tests/lint/types-name-their-owner.test.ts` re-derives it.
//
// Settings of the two on-demand catalogs: `toolSearch` and `skills.search` (`AgentOptions`).

/**
 * When and how skills move from the prompt to on-demand search. Set as `skills.search` on `Agent.create`.
 *
 * @public
 */
export interface SkillSearchSettings {
  /**
   * `"auto"` (default): search replaces the full list only when more than `threshold` skills are
   * visible to the model. `"always"`: search replaces it whenever at least one skill is installed.
   */
  mode?: "auto" | "always";
  /** Skill count above which `"auto"` switches to search. A non-negative integer. Default 20. */
  threshold?: number;
  /** Skills that stay listed in the `<skills>` block by name while the rest are searched. */
  alwaysListed?: string[];
  /** Most skills one `skill_search` call returns. A positive integer. Default 5. */
  maxResults?: number;
}

/**
 * When and how tools move from the request to on-demand search. Set as `toolSearch` on `Agent.create`.
 *
 * @public
 */
export interface ToolSearchSettings {
  /**
   * `"auto"` (default): tools are deferred only when more than `threshold` of them are deferrable.
   * `"always"`: deferrable tools are deferred whenever there is at least one.
   */
  mode?: "auto" | "always";
  /** Deferrable-tool count above which `"auto"` defers them. A non-negative integer. Default 30. */
  threshold?: number;
  /**
   * Tools that are never deferred, by the name the model sees: a custom tool's `name`, or an MCP
   * tool's `mcp_<server>_<tool>` name.
   */
  alwaysLoaded?: string[];
  /** Most tools one `tool_search` call loads. A positive integer. Default 5. */
  maxResults?: number;
}
