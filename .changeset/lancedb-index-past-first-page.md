---
"loopzero-rag": patch
---

The LanceDB vector store now finds an index in a directory with more than 10,000 tables (#224). It read only the first 10,000 table names, so an index past them looked missing: `query` returned no matches, `upsert` failed with "Table already exists", and `delete` and `deleteIndex` did nothing. The store now opens the table directly and reads every page of the listing only when that fails.
