// Text handling of the memory index (OC-131): the tokenizer, the stored `tsvector`, and the keyword
// query, built so a PostgreSQL index ranks chunks the way the SDK's SQLite index (FTS5) does.
//
// FTS5's default `unicode61` tokenizer splits on everything that is not a letter, a number or a
// private-use character, folds case, and strips diacritics from Latin letters. PostgreSQL's parser
// does none of that the same way (`magic-number` becomes three lexemes, and a database in the C
// locale drops non-ASCII letters), so the tokens are made here and stored as a `tsvector` literal
// with their positions. PostgreSQL only indexes and counts them.

/** PostgreSQL refuses a lexeme over 2,047 bytes; 500 characters stay under it in any script. */
const MAX_TOKEN_CHARS = 500;
/** The largest position a `tsvector` stores; later positions are clamped to it. */
const MAX_POSITION = 16383;

const TOKEN = /[\p{L}\p{N}\p{M}\p{Co}]+/gu;
const LATIN_DIACRITIC = /(\p{Script=Latin})\p{M}+/gu;

/** The tokens of `text`, in order: lowercased, Latin diacritics removed, as FTS5 `unicode61` does. */
export function tokenize(text: string): string[] {
  const folded = text
    .normalize("NFD")
    .replace(LATIN_DIACRITIC, "$1")
    .normalize("NFC")
    .toLowerCase();
  return (folded.match(TOKEN) ?? []).map((token) => token.slice(0, MAX_TOKEN_CHARS));
}

/** `value` quoted as a `tsvector` / `tsquery` lexeme. */
function lexeme(value: string): string {
  return `'${value.replaceAll("\\", "\\\\").replaceAll("'", "''")}'`;
}

/** What a chunk stores for search: its `tsvector` literal and its length in tokens (BM25's |D|). */
export interface ChunkSearchText {
  readonly vector: string;
  readonly tokenCount: number;
}

export function chunkSearchText(text: string): ChunkSearchText {
  const tokens = tokenize(text);
  const positions = new Map<string, number[]>();
  for (const [i, token] of tokens.entries()) {
    const list = positions.get(token) ?? [];
    list.push(Math.min(i + 1, MAX_POSITION));
    positions.set(token, list);
  }
  const vector = [...positions]
    .map(([token, list]) => `${lexeme(token)}:${[...new Set(list)].join(",")}`)
    .join(" ");
  return { vector, tokenCount: tokens.length };
}

/**
 * One phrase BM25 scores, as FTS5 scores it: its words in order (one for a plain word), the last
 * one a prefix when the query wrote `term*`. FTS5 counts a phrase as one term, with the number of
 * chunks holding the whole phrase as its document frequency and its occurrences as its frequency.
 */
export interface ScoredTerm {
  readonly words: readonly string[];
  readonly prefix: boolean;
  /** The `tsquery` that matches this phrase alone, for its document frequency. */
  readonly query: string;
}

/** A keyword query ready for SQL: what must match, and which terms the score sums over. */
export interface KeywordQuery {
  readonly match: string;
  readonly terms: readonly ScoredTerm[];
}

type Operator = "AND" | "OR" | "NOT";

interface Clause {
  readonly operator: Operator;
  readonly tokens: readonly string[];
  readonly prefix: boolean;
}

function termQuery(token: string, prefix: boolean): string {
  return prefix ? `${lexeme(token)}:*` : lexeme(token);
}

function clauseQuery(clause: Clause): string {
  const parts = clause.tokens.map((token, i) =>
    termQuery(token, clause.prefix && i === clause.tokens.length - 1),
  );
  return parts.length === 1 ? (parts[0] ?? "") : `(${parts.join(" <-> ")})`;
}

/** Split the query into quoted phrases, operators and words, keeping their order. */
function pieces(query: string): string[] {
  return query.match(/"[^"]*"|\S+/g) ?? [];
}

function isOperator(piece: string): piece is Operator {
  return piece === "AND" || piece === "OR" || piece === "NOT";
}

/** One quoted phrase or word as its tokens; a trailing `*` outside quotes makes it a prefix. */
function phraseOf(piece: string): { tokens: string[]; prefix: boolean } {
  const quoted = piece.length >= 2 && piece.startsWith('"') && piece.endsWith('"');
  if (quoted) return { tokens: tokenize(piece.slice(1, -1)), prefix: false };
  const prefix = /\*+$/.test(piece);
  return { tokens: tokenize(piece.replace(/\*+$/, "")), prefix };
}

function clauses(query: string): Clause[] {
  const out: Clause[] = [];
  let operator: Operator = "AND";
  for (const piece of pieces(query)) {
    if (isOperator(piece)) {
      operator = piece;
      continue;
    }
    const phrase = phraseOf(piece);
    if (phrase.tokens.length === 0) continue;
    out.push({ operator, ...phrase });
    operator = "AND";
  }
  // A leading operator has nothing on its left; FTS5's sanitizer drops it, and so does this.
  const first = out[0];
  if (first !== undefined && first.operator !== "AND") out[0] = { ...first, operator: "AND" };
  return out;
}

/**
 * Turn what the user typed into a {@link KeywordQuery}, with FTS5's query language as the SDK uses
 * it: words that must all appear, `"quoted phrases"`, `term*` prefixes, and `OR` / `NOT` between
 * terms (`AND` binds tighter than `OR`, as in FTS5). A word holding separators (`magic-number`) is a
 * phrase, as the SDK's FTS5 sanitizer makes it. Undefined when nothing searchable is left.
 *
 */
export function keywordQuery(query: string): KeywordQuery | undefined {
  const parsed = clauses(query);
  if (parsed.length === 0) return undefined;
  let match = "";
  for (const clause of parsed) {
    const q = clauseQuery(clause);
    if (match === "") match = q;
    else if (clause.operator === "OR") match = `${match} | ${q}`;
    else if (clause.operator === "NOT") match = `${match} & !${q}`;
    else match = `${match} & ${q}`;
  }
  // A negated phrase is absent from every matching chunk, so it would add nothing to a score.
  const terms = parsed
    .filter((clause) => clause.operator !== "NOT")
    .map((clause) => ({ words: clause.tokens, prefix: clause.prefix, query: clauseQuery(clause) }));
  return { match, terms };
}
