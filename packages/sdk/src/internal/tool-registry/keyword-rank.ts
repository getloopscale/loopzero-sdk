/**
 * Keyword ranking shared by the two on-demand catalogs the model searches: deferred tools
 * (`tool_search`) and skills left out of the prompt (`skill_search`).
 *
 * Deliberately lexical. Both catalogs are small (tens to a few hundred entries), the model writes
 * the query, and an embedding index would add a dependency and a provider call to every search for
 * a ranking the model can correct by searching again with other words.
 *
 * @internal
 */

/** One searchable entry: a name, a description and optional extra terms (server name, category). */
export interface RankableEntry {
  readonly name: string;
  readonly description: string;
  readonly keywords?: readonly string[];
}

/** Prefix of a query that selects entries by exact name instead of ranking them. */
export const SELECT_PREFIX = "select:";

/** Splits text into lowercase terms on punctuation, whitespace, `_`, `-` and camelCase boundaries. */
export function termsOf(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((term) => term.length > 0);
}

function scoreTerm(term: string, entry: RankableEntry, nameTerms: readonly string[]): number {
  let score = 0;
  if (nameTerms.includes(term)) score += 5;
  else if (entry.name.toLowerCase().includes(term)) score += 3;
  const keywordTerms = (entry.keywords ?? []).flatMap(termsOf);
  if (keywordTerms.includes(term)) score += 3;
  const descriptionTerms = termsOf(entry.description);
  if (descriptionTerms.includes(term)) score += 2;
  else if (descriptionTerms.some((word) => word.startsWith(term))) score += 1;
  return score;
}

/** Relevance of `entry` to the query terms; 0 means no term matched. */
function scoreEntry(entry: RankableEntry, queryTerms: readonly string[], query: string): number {
  const nameTerms = termsOf(entry.name);
  let score = entry.name.toLowerCase() === query.trim().toLowerCase() ? 10 : 0;
  for (const term of queryTerms) score += scoreTerm(term, entry, nameTerms);
  return score;
}

/**
 * The entries most relevant to `query`, best first, at most `limit`. Entries that match no term
 * are left out, and ties keep the catalog order so the answer is stable between runs.
 */
export function rankByQuery<T extends RankableEntry>(
  entries: readonly T[],
  query: string,
  limit: number,
): T[] {
  const queryTerms = [...new Set(termsOf(query))];
  if (queryTerms.length === 0) return [];
  return entries
    .map((entry, index) => ({ entry, index, score: scoreEntry(entry, queryTerms, query) }))
    .filter((scored) => scored.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)
    .map((scored) => scored.entry);
}

/**
 * Resolves a `select:<name>,<name>` query against the catalog by exact name. Returns `undefined`
 * when the query is not a selection, so the caller ranks it instead.
 */
export function selectByName<T extends RankableEntry>(
  entries: readonly T[],
  query: string,
): { found: T[]; missing: string[] } | undefined {
  const trimmed = query.trim();
  if (!trimmed.toLowerCase().startsWith(SELECT_PREFIX)) return undefined;
  const names = trimmed
    .slice(SELECT_PREFIX.length)
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
  const found: T[] = [];
  const missing: string[] = [];
  for (const name of names) {
    const entry = entries.find((candidate) => candidate.name === name);
    if (entry === undefined) missing.push(name);
    else if (!found.includes(entry)) found.push(entry);
  }
  return { found, missing };
}
