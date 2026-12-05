/**
 * The memory index's tokenizer and keyword-query builder (OC-131), with no database: they decide
 * which chunks a PostgreSQL index matches and how BM25 counts them, so they must cut text the way
 * FTS5's `unicode61` tokenizer does.
 */
import { describe, expect, it } from "vitest";

import { chunkSearchText, keywordQuery, tokenize } from "../src/internal/index-text.js";

describe("tokenize", () => {
  it("splits on punctuation and lowercases, as unicode61 does", () => {
    expect(tokenize("The magic-number is 8675309.")).toEqual([
      "the",
      "magic",
      "number",
      "is",
      "8675309",
    ]);
  });

  it("removes diacritics from Latin letters", () => {
    expect(tokenize("Café Brasília João")).toEqual(["cafe", "brasilia", "joao"]);
  });

  it("keeps a run of CJK characters as one token, as unicode61 does", () => {
    expect(tokenize("記憶はマークダウン")).toEqual(["記憶はマークダウン"]);
  });

  it("returns nothing for text with no letters or digits", () => {
    expect(tokenize(" -- ... !! ")).toEqual([]);
  });

  it("cuts a token longer than PostgreSQL accepts for a lexeme", () => {
    const [token] = tokenize("a".repeat(5000));
    expect(token).toHaveLength(500);
  });
});

describe("chunkSearchText", () => {
  it("stores each token with every position it appears at and counts all tokens", () => {
    expect(chunkSearchText("deploy the deploy")).toEqual({
      vector: "'deploy':1,3 'the':2",
      tokenCount: 3,
    });
  });

  it("is empty for text with no tokens", () => {
    expect(chunkSearchText("---")).toEqual({ vector: "", tokenCount: 0 });
  });

  it("clamps positions past the largest one a tsvector stores", () => {
    const text = `${"x ".repeat(16400)}last`;
    const { vector, tokenCount } = chunkSearchText(text);
    expect(tokenCount).toBe(16401);
    expect(vector).toContain("'last':16383");
  });
});

describe("keywordQuery", () => {
  it("requires every word", () => {
    expect(keywordQuery("deploy script")?.match).toBe("'deploy' & 'script'");
  });

  it("turns a word holding separators into a phrase, as the FTS5 sanitizer does", () => {
    expect(keywordQuery("magic-number")?.match).toBe("('magic' <-> 'number')");
  });

  it("keeps a quoted phrase as a phrase", () => {
    expect(keywordQuery('"pour over" coffee')?.match).toBe("('pour' <-> 'over') & 'coffee'");
  });

  it("scores a phrase as one term, as FTS5 does", () => {
    expect(keywordQuery('"pour over" coffee')?.terms).toEqual([
      { words: ["pour", "over"], prefix: false, query: "('pour' <-> 'over')" },
      { words: ["coffee"], prefix: false, query: "'coffee'" },
    ]);
  });

  it("treats a trailing star as a prefix", () => {
    const query = keywordQuery("depl*");
    expect(query?.match).toBe("'depl':*");
    expect(query?.terms).toEqual([{ words: ["depl"], prefix: true, query: "'depl':*" }]);
  });

  it("honours OR and NOT, and leaves negated words out of the score", () => {
    const query = keywordQuery("cats OR dogs NOT birds");
    expect(query?.match).toBe("'cats' | 'dogs' & !'birds'");
    expect(query?.terms.map((t) => t.words)).toEqual([["cats"], ["dogs"]]);
  });

  it("drops an operator with nothing on its left", () => {
    expect(keywordQuery("NOT birds")?.match).toBe("'birds'");
  });

  it("is undefined when nothing searchable is left", () => {
    expect(keywordQuery('"" () *')).toBeUndefined();
  });

  it("makes a word split by an apostrophe a phrase, so no quote reaches the tsquery", () => {
    expect(keywordQuery("it's")?.match).toBe("('it' <-> 's')");
  });
});
