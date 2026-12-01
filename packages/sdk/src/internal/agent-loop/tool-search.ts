// Tool search for one run (`AgentOptions.toolSearch`).
//
// The run's catalog is split in two. The VISIBLE list is what each request declares and what
// dispatch accepts; the DEFERRED pool holds the rest. `tool_search` moves the tools matching its
// query from the pool into the visible list, so from the next model step on they are declared with
// their full schema and dispatch finds them by name like any other tool. Nothing else changes for a
// loaded tool: hooks, permissions and MCP execution are the same code path.
//
// Loaded tools are appended, never inserted, so the request prefix stays stable for prompt caching.

import { ConfigurationError } from "../../errors.js";
import type { ToolSearchSettings } from "../../types/on-demand-catalog.js";
import type { LlmMessage } from "../llm/types.js";
import { rankByQuery, selectByName } from "../tool-registry/keyword-rank.js";
import type { ResolvedTool } from "./types.js";

/** The model-facing name of the search tool. */
export const TOOL_SEARCH_TOOL_NAME = "tool_search";

const DEFAULT_THRESHOLD = 30;
const DEFAULT_MAX_RESULTS = 5;

function isDeferrable(tool: ResolvedTool): boolean {
  return tool.origin === "mcp" || tool.origin === "custom";
}

/** Names of every tool the prior conversation called; they stay loaded so the replay makes sense. */
export function calledToolNames(messages: readonly LlmMessage[]): Set<string> {
  const names = new Set<string>();
  for (const message of messages) {
    if (typeof message.content === "string") continue;
    for (const part of message.content) {
      if (part.type === "tool_use") names.add(part.name);
    }
  }
  return names;
}

function describeLoaded(tools: readonly ResolvedTool[]): string {
  return tools.map((tool) => `- ${tool.name}: ${tool.description}`).join("\n");
}

const QUERY_SCHEMA: Record<string, unknown> = {
  type: "object",
  required: ["query"],
  properties: {
    query: {
      type: "string",
      description:
        'Words describing the capability you need (for example "create github issue"), or "select:<name>,<name>" to load tools by exact name.',
    },
  },
};

function searchToolDescription(deferredCount: number): string {
  return (
    `Find and load tools. ${deferredCount} more tools are installed but not loaded yet, to keep the ` +
    "context small. Call this with a query describing what you need; the matching tools are loaded " +
    "and you can call them from your next step."
  );
}

function readQuery(input: Record<string, unknown>): string {
  const query = input.query;
  if (typeof query !== "string" || query.trim().length === 0) {
    throw new ConfigurationError("tool_search: `query` must be a non-empty string", {
      code: "tool_search_query_invalid",
    });
  }
  return query;
}

/** The two halves of a run's catalog: declared to the model, and waiting to be found. */
interface SplitCatalog {
  readonly visible: ResolvedTool[];
  readonly pool: ResolvedTool[];
}

/** Moves `picked` from the pool to the visible list and reports what happened to the model. */
function load(
  { visible, pool }: SplitCatalog,
  picked: readonly ResolvedTool[],
  missing: readonly string[],
  query: string,
): string {
  for (const tool of picked) {
    pool.splice(pool.indexOf(tool), 1);
    visible.push(tool);
  }
  const lines: string[] = [];
  if (picked.length > 0) {
    lines.push(
      `Loaded ${picked.length} tool(s); call them from your next step:`,
      describeLoaded(picked),
    );
  } else {
    lines.push(`No unloaded tool matches "${query}". Try other words.`);
  }
  if (missing.length > 0) lines.push(`Not found: ${missing.join(", ")}.`);
  lines.push(`${pool.length} tool(s) are still not loaded.`);
  return lines.join("\n");
}

function buildSearchTool(catalog: SplitCatalog, maxResults: number): ResolvedTool {
  const { visible, pool } = catalog;
  return {
    name: TOOL_SEARCH_TOOL_NAME,
    description: searchToolDescription(pool.length),
    inputSchema: QUERY_SCHEMA,
    origin: "custom",
    customHandler: (input) => {
      const query = readQuery(input);
      const selected = selectByName(pool, query);
      if (selected !== undefined) {
        // A name already loaded is not "missing": the model asked for something it already has.
        const missing = selected.missing.filter((n) => !visible.some((t) => t.name === n));
        return load(catalog, selected.found, missing, query);
      }
      // An MCP tool is also found by its server's name and its own unprefixed name.
      const entries = pool.map((tool) => ({
        name: tool.name,
        description: tool.description,
        keywords: [tool.mcpServerName ?? "", tool.mcpToolName ?? ""],
        tool,
      }));
      const ranked = rankByQuery(entries, query, maxResults).map((entry) => entry.tool);
      return load(catalog, ranked, [], query);
    },
  };
}

/**
 * Applies `settings` to a run's full catalog and returns the visible list the loop works with.
 * Returns `tools` itself when tool search is off or not triggered.
 *
 * @param priorToolNames tools the conversation already called; never deferred.
 */
export function applyToolSearch(
  tools: ResolvedTool[],
  settings: ToolSearchSettings | undefined,
  priorToolNames: ReadonlySet<string>,
): ResolvedTool[] {
  if (settings === undefined) return tools;
  const alwaysLoaded = new Set(settings.alwaysLoaded ?? []);
  const pool = tools.filter(
    (tool) => isDeferrable(tool) && !alwaysLoaded.has(tool.name) && !priorToolNames.has(tool.name),
  );
  const threshold = settings.threshold ?? DEFAULT_THRESHOLD;
  const active = settings.mode === "always" ? pool.length > 0 : pool.length > threshold;
  if (!active) return tools;
  if (tools.some((tool) => tool.name === TOOL_SEARCH_TOOL_NAME)) {
    throw new ConfigurationError(
      `toolSearch: a tool named "${TOOL_SEARCH_TOOL_NAME}" is already in the catalog; rename it or turn tool search off`,
      { code: "tool_search_name_taken" },
    );
  }
  const visible = tools.filter((tool) => !pool.includes(tool));
  visible.push(buildSearchTool({ visible, pool }, settings.maxResults ?? DEFAULT_MAX_RESULTS));
  return visible;
}
