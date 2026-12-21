/**
 * The user level of the context: `LOOPZERO.md` and `rules/*.md` under {@link userRoot}, read when
 * `local.settingSources` names `"user"` (or `"all"`), the grant the user `mcp.json` already takes.
 *
 * Two rules decide how the user level meets the project level, and both follow what the Claude Code
 * CLI does with `~/.claude/CLAUDE.md` and `~/.claude/rules/`:
 *
 *   - `LOOPZERO.md` from both levels is loaded. The user file carries a lower priority than any
 *     project spec, so it comes first in the prompt and the project's text comes after it.
 *   - A rule is named by its file name, and a project rule of the same name shadows the user rule.
 *     The project rule shadows even when it is inactive for this turn (its `paths` match no touched
 *     file): the project chose that rule's meaning, and an inactive rule is still that choice.
 *
 * Read through the same `runDiscovery` the project level uses, so parsing, activation and truncation
 * cannot drift between the two levels.
 *
 * Internal module, not part of the public API.
 */

import { basename } from "node:path";

import { userRoot } from "../../persistence/paths.js";
import type { AggregatorSource } from "./context-aggregator.js";
import {
  admittedSpecs,
  DEFAULT_DISCOVERY_SPECS,
  type DiscoverySpec,
  walkUpForGlob,
} from "./context-discovery.js";
import { runDiscovery } from "./context-discovery-runner.js";

const USER_LOOPZERO_MD_ID = "user:LOOPZERO.md";
const USER_RULES_ID = "user:rules";

/**
 * Priorities below every default project spec (the lowest is `AGENTS.md` at 10), so the whole user
 * level reads before the project level, the order the Claude Code CLI composes its memory in.
 */
const USER_SPECS: ReadonlyArray<DiscoverySpec> = [
  {
    id: USER_LOOPZERO_MD_ID,
    pattern: "LOOPZERO.md",
    scope: "cwd-only",
    parser: "plain-markdown",
    // The user file is outside every project, so there is no repository to bound an import by.
    followImports: false,
    priority: 5,
  },
  {
    id: USER_RULES_ID,
    pattern: "rules/*.md",
    scope: "globbed",
    parser: "rules-frontmatter",
    followImports: false,
    priority: 6,
  },
];

/** Input to {@link discoverUserContext}. */
export interface UserContextOptions {
  readonly maxBytesPerFile: number;
  readonly touchedFiles: ReadonlyArray<string>;
  /** Rule file names the project level declares; a user rule with one of these names is skipped. */
  readonly projectRuleNames: ReadonlySet<string>;
}

/**
 * The user-level context sources, ready for the aggregator.
 *
 * Each source is named `user:LOOPZERO.md` or `user:rules/<file>`, so a snapshot says where it came
 * from without carrying the absolute path of the user's home.
 */
export async function discoverUserContext(opts: UserContextOptions): Promise<AggregatorSource[]> {
  const discovered = await runDiscovery({
    cwd: userRoot(),
    maxBytesPerFile: opts.maxBytesPerFile,
    specs: USER_SPECS,
    touchedFiles: opts.touchedFiles,
  });
  return discovered.flatMap((source): AggregatorSource[] => {
    if (source.id === USER_LOOPZERO_MD_ID) return [source];
    const name = basename(source.source);
    if (opts.projectRuleNames.has(name)) return [];
    return [{ ...source, id: `${USER_RULES_ID}/${name}` }];
  });
}

/**
 * The file names of every rule the project level declares, active or not, across the rule specs the
 * consumer's compat grant admits (`undefined` admits every spec, as in `runDiscovery`).
 */
export async function projectRuleNames(
  cwd: string,
  declaredCompatKinds: ReadonlyArray<string> | undefined,
): Promise<Set<string>> {
  const names = new Set<string>();
  const ruleSpecs = admittedSpecs(DEFAULT_DISCOVERY_SPECS, declaredCompatKinds).filter(
    (spec) => spec.parser === "rules-frontmatter" && typeof spec.pattern === "string",
  );
  for (const spec of ruleSpecs) {
    for (const path of await walkUpForGlob(cwd, spec.pattern as string)) {
      names.add(basename(path));
    }
  }
  return names;
}
