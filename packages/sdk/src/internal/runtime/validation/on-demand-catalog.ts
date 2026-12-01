import { ConfigurationError } from "../../../errors.js";
import type {
  AgentOptions,
  SkillSearchSettings,
  ToolSearchSettings,
} from "../../../types/agent.js";

/**
 * Boundary checks for the two on-demand catalogs: `toolSearch` and `skills.search`. They share a
 * shape (mode, threshold, an always-present list, a result cap), so they share the rules, and each
 * reports under its own code so a caller can tell which option was wrong.
 *
 * @internal
 */

type OnDemandSettings = ToolSearchSettings | SkillSearchSettings;

function numberProblem(settings: OnDemandSettings): string | undefined {
  const { threshold, maxResults } = settings;
  if (threshold !== undefined && (!Number.isInteger(threshold) || threshold < 0)) {
    return `threshold must be a non-negative integer, got ${String(threshold)}`;
  }
  if (maxResults !== undefined && (!Number.isInteger(maxResults) || maxResults < 1)) {
    return `maxResults must be a positive integer, got ${String(maxResults)}`;
  }
  return undefined;
}

/** What is wrong with `settings`, or `undefined` when nothing is. */
function shapeProblem(
  settings: OnDemandSettings,
  listKey: "alwaysLoaded" | "alwaysListed",
): string | undefined {
  if (typeof settings !== "object" || settings === null) {
    return `expected an object, got ${String(settings)}`;
  }
  const mode = settings.mode;
  if (mode !== undefined && mode !== "auto" && mode !== "always") {
    return `mode must be "auto" or "always", got ${JSON.stringify(mode)}`;
  }
  const list = (settings as Record<string, unknown>)[listKey];
  if (list !== undefined && (!Array.isArray(list) || list.some((n) => typeof n !== "string"))) {
    return `${listKey} must be an array of names`;
  }
  return numberProblem(settings);
}

/** Rejects a malformed `toolSearch` with `tool_search_invalid`. @internal */
export function validateToolSearchSettings(settings: ToolSearchSettings | undefined): void {
  if (settings === undefined) return;
  const problem = shapeProblem(settings, "alwaysLoaded");
  if (problem !== undefined) {
    throw new ConfigurationError(`toolSearch: ${problem}`, { code: "tool_search_invalid" });
  }
}

/** Rejects a malformed `skills.search` with `skill_search_invalid`. @internal */
export function validateSkillSearchSettings(settings: SkillSearchSettings | undefined): void {
  if (settings === undefined) return;
  const problem = shapeProblem(settings, "alwaysListed");
  if (problem !== undefined) {
    throw new ConfigurationError(`skills.search: ${problem}`, { code: "skill_search_invalid" });
  }
}

/**
 * Validates both options at `Agent.create()`. A cloud agent cannot honour either — the catalog is
 * assembled by the local loop — so it is refused rather than silently sending everything.
 *
 * @internal
 */
export function validateOnDemandCatalogs(options: AgentOptions): void {
  validateToolSearchSettings(options.toolSearch);
  const skillSearch = typeof options.skills === "object" ? options.skills.search : undefined;
  validateSkillSearchSettings(skillSearch);
  if (options.cloud === undefined) return;
  const option = options.toolSearch !== undefined ? "toolSearch" : "skills.search";
  if (options.toolSearch !== undefined || skillSearch !== undefined) {
    throw new ConfigurationError(
      `${option} is local-only: a cloud agent's tool catalog and skills are assembled on the platform, which does not search them on demand. Remove the option or run the agent locally.`,
      { code: "cloud_on_demand_catalog_rejected" },
    );
  }
}
